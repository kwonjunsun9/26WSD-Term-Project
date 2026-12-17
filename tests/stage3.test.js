import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDb } from '../src/db.js';
import { assertSchemaVersion, createTempDbDirectory, meetingFixture, startFileApp as startApp } from './helpers.js';

async function fixture(t, dbPath) {
  const context = await meetingFixture(t, dbPath, '/meal');
  const { request, leader, member, meeting } = context;

  // Confirms the first hour of the schedule. Each entry is [account, number of its two slots to fill].
  async function confirm({ path }, entries = [[leader, 2], [member, 2]]) {
    const timePath = path.replace(/meal$/, 'time');
    const { body } = await request(timePath, { cookie: leader.cookie });
    const slots = body.time.slots.slice(0, 2).map(({ startAt }) => startAt);
    for (const [account, size] of entries) {
      const saved = await request(`${timePath}/availability`, {
        method: 'PUT', cookie: account.cookie, data: { slots: slots.slice(0, size) },
      });
      assert.equal(saved.status, 204);
    }
    assert.equal((await request(`${timePath}/close`, { cookie: leader.cookie, data: {} })).status, 204);
    const confirmed = await request(`${timePath}/confirm`, { cookie: leader.cookie, data: { startAt: slots[0] } });
    assert.equal(confirmed.status, 204);
  }
  async function createMeeting() {
    const created = await context.createMeeting();
    await confirm(created);
    return created;
  }
  await confirm(meeting);

  const send = (account, suffix = '', options = {}) =>
    request(`${meeting.path}${suffix}`, { cookie: account?.cookie, ...options });
  const post = (account, suffix, data = {}) => send(account, suffix, { data });

  async function propose(account, name, path = meeting.path) {
    const response = await request(`${path}/candidates`, { cookie: account.cookie, data: { name } });
    assert.equal(response.status, 201);
    return response.body.candidate;
  }
  async function openVoting() {
    assert.equal((await post(leader, '/close')).status, 204);
    assert.equal((await post(leader, '/open-voting')).status, 204);
  }
  async function read(account) {
    const response = await send(account);
    assert.equal(response.status, 200);
    return response.body.meal;
  }
  return {
    ...context, createMeeting, createUnconfirmed: context.createMeeting, confirm, send, post, propose, openVoting, read,
  };
}

test('버전 1 회의에 식사 결정 행을 하나씩 만들고 재실행해도 중복되지 않는다', (t) => {
  const { path, cleanup } = createTempDbDirectory();
  t.after(cleanup);
  const original = new DatabaseSync(path);
  try {
    original.exec(readFileSync(new URL('../db/migrations/001-members-teams-meetings.sql', import.meta.url), 'utf8'));
    original.exec(`
      PRAGMA user_version = 1;
      INSERT INTO users (id, username, display_name, password_salt, password_hash)
        VALUES (1, 'legacy-user', '기존 사용자', 'salt', 'hash');
      INSERT INTO teams VALUES (1, '기존 팀', 'code');
      INSERT INTO team_members VALUES (1, 1, 'LEADER');
      INSERT INTO meetings (id, team_id, created_by, title)
        VALUES (3, 1, 1, '기존 회의'), (8, 1, 1, '다른 회의');
    `);
  } finally {
    original.close();
  }

  for (let open = 0; open < 2; open += 1) {
    const db = openDb(path);
    try {
      assertSchemaVersion(db);
      assert.deepEqual(db.prepare('SELECT meeting_id, state FROM meal_decisions ORDER BY meeting_id')
        .all().map(({ meeting_id, state }) => [meeting_id, state]), [[3, 'COLLECTING'], [8, 'COLLECTING']]);
      assert.equal(db.prepare('SELECT title FROM meetings WHERE id = 3').get().title, '기존 회의');
      assert.throws(() => db.exec('INSERT INTO meal_decisions (meeting_id) VALUES (3)'), /UNIQUE constraint failed/);
    } finally {
      db.close();
    }
  }
});

test('팀원마다 메뉴 하나 또는 미제출로 응답하고 마감 뒤에는 응답할 수 없다', async (t) => {
  const { request, leader, member, outsider, otherTeam, meeting, send, post, propose, read } = await fixture(t);
  assert.deepEqual(await read(member), {
    state: 'COLLECTING', candidates: [], skippedUserIds: [], canPropose: true, votedCandidateId: null, result: null,
  });
  assert.equal((await send()).status, 401);
  assert.equal((await send(outsider)).status, 403);
  assert.equal((await post(outsider, '/candidates', { name: '비빔면' })).status, 403);
  assert.equal((await request(`/teams/${otherTeam.id}/meetings/${meeting.id}/meal`, { cookie: outsider.cookie })).status, 404);
  for (const action of ['/close', '/reopen', '/reroll']) assert.equal((await post(member, action)).status, 403);
  assert.equal((await post(leader, '/close')).body.code, 'MEAL_CANDIDATES_REQUIRED');
  assert.equal((await post(leader, '/reopen')).body.code, 'MEAL_STATE_CONFLICT');
  assert.equal((await post(member, '/candidates', { name: '   ' })).status, 400);

  const recommendation = await post(member, '/recommendation');
  assert.equal(recommendation.status, 200);
  assert.ok(['비빔밥', '제육볶음', '김치찌개', '순두부찌개', '국밥', '돈가스',
    '짜장면', '쌀국수', '초밥', '파스타', '햄버거', '카레'].includes(recommendation.body.name));
  assert.equal((await read(member)).candidates.length, 0);

  const submit = () => post(member, '/candidates', { name: '  비빔면  ' });
  const race = await Promise.all([submit(), submit()]);
  assert.deepEqual(race.map(({ status }) => status).sort(), [201, 409]);
  assert.equal((await post(leader, '/skip')).status, 204);
  for (const [action, data] of [['/candidates', { name: '냉면' }], ['/skip']]) {
    const again = await post(member, action, data);
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'MEAL_ALREADY_SUBMITTED');
  }
  assert.equal((await post(leader, '/skip')).status, 204);
  const meal = await read(member);
  assert.deepEqual(meal.candidates.map(({ name, submittedBy }) => [name, submittedBy]), [['비빔면', member.id]]);
  assert.deepEqual(meal.skippedUserIds, [leader.id]);

  assert.equal((await post(leader, '/close')).status, 204);
  assert.equal((await read(member)).state, 'CLOSED');
  assert.equal((await post(member, '/open-voting')).status, 403);
  assert.equal((await post(member, '/finalize-random')).status, 403);
  for (const response of [
    await post(member, '/candidates', { name: '늦은 제안' }), await post(member, '/skip'), await post(member, '/recommendation'),
  ]) {
    assert.equal(response.status, 409);
    assert.equal(response.body.code, 'MEAL_STATE_CONFLICT');
  }
});

test('팀장은 결과를 다시 뽑거나 모두 지우고 다시 접수한다', async (t) => {
  const { db, leader, member, meeting, createMeeting, post, propose, read } = await fixture(t);
  const candidate = await propose(member, '냉면');
  const otherMeeting = await createMeeting();
  await propose(member, '냉면', otherMeeting.path);
  assert.equal((await post(leader, '/skip')).status, 204);
  assert.equal((await post(leader, '/reroll')).status, 409);
  assert.equal((await post(leader, '/close')).status, 204);
  assert.equal((await post(leader, '/finalize-random')).status, 204);
  assert.equal((await post(leader, '/reroll')).status, 204);
  assert.equal((await read(member)).result.candidateId, candidate.id);
  assert.equal(db.prepare('SELECT count(*) AS count FROM meal_results WHERE meeting_id = ?').get(meeting.id).count, 1);

  assert.equal((await post(leader, '/reopen')).status, 204);
  const { state, candidates, skippedUserIds, result } = await read(member);
  assert.deepEqual([state, candidates, skippedUserIds, result], ['COLLECTING', [], [], null]);
  assert.equal((await post(leader, '/reopen')).status, 409);
  for (const user of [leader, member]) assert.equal((await post(user, '/skip')).status, 204);
  assert.equal((await post(leader, '/close')).status, 409);
  assert.equal((await post(member, '/reopen')).status, 403);
  assert.equal((await post(leader, '/reopen')).status, 204);
  await propose(member, '국밥');
  assert.equal((await post(leader, '/reopen')).status, 409);
  assert.equal(db.prepare('SELECT count(*) AS count FROM meal_candidates').get().count, 2);
});

test('사용자당 한 표를 저장하고 팀장이 유일한 최다 득표 후보를 확정한다', async (t) => {
  const { db, leader, member, outsider, meeting, createMeeting, post, propose, openVoting, read } = await fixture(t);
  const winner = await propose(member, '제육덮밥');
  const loser = await propose(leader, '샐러드');
  const otherMeeting = await createMeeting();
  const foreignCandidate = await propose(member, '김밥', otherMeeting.path);
  assert.equal((await post(member, '/votes', { candidateId: winner.id })).status, 409);

  await openVoting();
  assert.equal((await post(leader, '/finalize-vote')).body.code, 'MEAL_VOTES_REQUIRED');
  assert.equal((await post(member, '/finalize-vote')).status, 403);
  assert.equal((await post(outsider, '/votes', { candidateId: winner.id })).status, 403);
  assert.equal((await post(member, '/votes', { candidateId: foreignCandidate.id })).status, 404);
  assert.equal((await post(member, '/votes', { candidateId: [winner.id] })).status, 400);

  const vote = () => post(member, '/votes', { candidateId: winner.id });
  const repeated = await Promise.all([vote(), vote()]);
  assert.deepEqual(repeated.map(({ status }) => status).sort(), [204, 409]);
  assert.equal(repeated.find(({ status }) => status === 409).body.code, 'MEAL_ALREADY_VOTED');
  assert.equal((await post(member, '/votes', { candidateId: loser.id })).status, 409);
  assert.equal((await read(member)).votedCandidateId, winner.id);
  assert.equal((await read(leader)).votedCandidateId, null);
  assert.equal((await post(leader, '/finalize-vote', { candidateId: loser.id })).body.code, 'MEAL_NOT_TOP_CANDIDATE');
  assert.equal((await post(leader, '/finalize-vote')).status, 204);

  const meal = await read(member);
  assert.equal(meal.state, 'FINALIZED');
  assert.equal(meal.result.candidateId, winner.id);
  assert.equal(meal.result.name, winner.name);
  assert.equal(meal.result.method, 'VOTE');
  assert.ok(Number.isFinite(Date.parse(meal.result.finalizedAt)));
  assert.equal(db.prepare('SELECT finalized_by FROM meal_results WHERE meeting_id = ?').get(meeting.id).finalized_by, leader.id);
  assert.equal((await post(leader, '/votes', { candidateId: winner.id })).status, 409);
  assert.equal((await post(leader, '/finalize-vote')).status, 409);
  assert.equal((await post(leader, '/reroll')).status, 409);

  assert.throws(() => db.prepare('INSERT INTO meal_votes VALUES (?, ?, ?)').run(meeting.id, leader.id, foreignCandidate.id),
    /FOREIGN KEY constraint failed/);
});

test('투표가 동률이면 팀장이 현재 공동 1위 중에서만 선택할 수 있다', async (t) => {
  const { db, leader, member, meeting, post, propose, openVoting, read } = await fixture(t);
  const first = await propose(member, '김치찜');
  const second = await propose(leader, '감자탕');
  // Stored before each member was limited to one menu.
  const unvoted = db.prepare(
    "INSERT INTO meal_candidates (meeting_id, submitted_by, name) VALUES (?, ?, '볶음밥') RETURNING id",
  ).get(meeting.id, leader.id);
  await openVoting();
  assert.equal((await post(member, '/votes', { candidateId: first.id })).status, 204);
  assert.equal((await post(leader, '/votes', { candidateId: second.id })).status, 204);

  const missingSelection = await post(leader, '/finalize-vote');
  assert.equal(missingSelection.status, 409);
  assert.equal(missingSelection.body.code, 'MEAL_TIE_SELECTION_REQUIRED');
  assert.equal((await post(leader, '/finalize-vote', { candidateId: unvoted.id })).body.code, 'MEAL_NOT_TOP_CANDIDATE');
  assert.equal((await read(member)).state, 'VOTING');
  assert.equal((await post(leader, '/finalize-vote', { candidateId: second.id })).status, 204);
  const { result, candidates } = await read(member);
  assert.equal(result.candidateId, second.id);
  assert.equal(result.method, 'VOTE');
  assert.deepEqual(candidates.map(({ votes }) => votes), [1, 1, 0]);
});

test('별도 DB 연결에서 동시에 랜덤 확정해도 해당 회의의 후보 하나만 저장된다', async (t) => {
  const { path, cleanup } = createTempDbDirectory();
  let firstApp;
  let secondApp;
  try {
    firstApp = await fixture(t, path);
    secondApp = await startApp(t, path);
  } finally {
    // Run after both apps close their SQLite connections.
    t.after(cleanup);
  }
  const { db, leader, member, meeting, post, propose, createMeeting, read } = firstApp;
  const first = await propose(member, '메밀국수');
  const second = await propose(leader, '수육');
  const otherMeeting = await createMeeting();
  await propose(member, '족발', otherMeeting.path);

  assert.equal((await post(leader, '/finalize-random')).status, 409);
  assert.equal((await post(leader, '/close')).status, 204);
  const race = await Promise.all([
    post(leader, '/finalize-random'),
    secondApp.request(`${meeting.path}/finalize-random`, { cookie: leader.cookie, data: {} }),
  ]);
  assert.deepEqual(race.map(({ status }) => status).sort(), [204, 409]);
  const meal = await read(member);
  assert.equal(meal.state, 'FINALIZED');
  assert.equal(meal.result.method, 'RANDOM');
  assert.ok([first.id, second.id].includes(meal.result.candidateId));
  assert.equal(meal.result.name, [first, second].find(({ id }) => id === meal.result.candidateId).name);
  assert.equal((await post(leader, '/finalize-random')).status, 409);
  assert.equal((await post(leader, '/open-voting')).status, 409);
  assert.equal(db.prepare('SELECT count(*) AS count FROM meal_results').get().count, 1);

  const reopened = openDb(path);
  try {
    assert.equal(reopened.prepare('SELECT candidate_id FROM meal_results WHERE meeting_id = ?').get(meeting.id).candidate_id,
      meal.result.candidateId);
  } finally {
    reopened.close();
  }
});

test('식사 결정 행이나 결과를 저장하지 못하면 회의 생성과 확정 상태를 각각 롤백한다', async (t) => {
  const { db, leader, member, team, meeting, request, post, propose, openVoting, read } = await fixture(t);
  const log = t.mock.method(console, 'error', () => {});
  db.exec(`
    CREATE TRIGGER reject_meal_decision BEFORE INSERT ON meal_decisions BEGIN
      SELECT RAISE(ABORT, 'test decision failure');
    END;
  `);
  const failedMeeting = await request(`/teams/${team.id}/meetings`, { cookie: leader.cookie, data: { title: '실패 회의' } });
  assert.equal(failedMeeting.status, 500);
  assert.match(log.mock.calls[0].arguments[0].message, /test decision failure/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM meetings').get().count, 1);
  assert.equal(db.prepare('SELECT count(*) AS count FROM meal_decisions').get().count, 1);
  db.exec('DROP TRIGGER reject_meal_decision');

  const candidate = await propose(member, '된장찌개');
  await openVoting();
  assert.equal((await post(member, '/votes', { candidateId: candidate.id })).status, 204);
  const before = await read(member);
  db.exec(`
    CREATE TRIGGER reject_meal_result BEFORE INSERT ON meal_results BEGIN
      SELECT RAISE(ABORT, 'test result failure');
    END;
  `);
  const failedFinalize = await post(leader, '/finalize-vote');
  assert.equal(failedFinalize.status, 500);
  assert.match(log.mock.calls[1].arguments[0].message, /test result failure/);
  assert.deepEqual(await read(member), before);
  assert.equal(db.prepare('SELECT count(*) AS count FROM meal_results').get().count, 0);
  assert.equal(db.prepare('SELECT state FROM meal_decisions WHERE meeting_id = ?').get(meeting.id).state, 'VOTING');

  db.exec('DROP TRIGGER reject_meal_result');
  assert.equal((await post(leader, '/finalize-vote')).status, 204);
  assert.equal((await read(member)).result.candidateId, candidate.id);
});

test('약속이 확정되기 전에도 모든 팀원이 메뉴를 정할 수 있다', async (t) => {
  const { db, request, leader, member, createUnconfirmed } = await fixture(t);
  for (const state of ['RECRUITING', 'CLOSED']) {
    const { id, path } = await createUnconfirmed();
    db.prepare('UPDATE meetings SET state = ? WHERE id = ?').run(state, id);
    const send = (account, suffix, data) => request(`${path}${suffix}`, { cookie: account.cookie, data });
    assert.equal((await send(member, '')).body.meal.canPropose, true);
    assert.equal((await send(member, '/candidates', { name: '냉면' })).status, 201);
    assert.equal((await send(leader, '/skip', {})).status, 204);
    assert.equal((await send(leader, '/close', {})).status, 204);
    assert.equal((await send(leader, '/finalize-random', {})).status, 204);
    assert.equal((await send(member, '')).body.meal.result.name, '냉면');
    assert.equal(db.prepare('SELECT state FROM meetings WHERE id = ?').get(id).state, state);
  }
});

test('제출한 메뉴는 접수 마감 전까지 본인만 수정할 수 있다', async (t) => {
  const { request, leader, member, post, read, meeting, team } = await fixture(t);
  const { body: { candidate } } = await post(member, '/candidates', { name: '토스트' });
  assert.equal((await post(leader, '/candidates', { name: '국밥' })).status, 201);
  const rename = (account, name, id = candidate.id) =>
    request(`/teams/${team.id}/meetings/${meeting.id}/meal/candidates/${id}`,
      { method: 'PATCH', cookie: account.cookie, data: { name } });

  assert.equal((await rename(leader, '김밥')).body.code, 'MEAL_OWNER_REQUIRED');
  assert.equal((await rename(member, ' 국밥 ')).status, 204);
  assert.equal((await rename(member, ' ')).status, 400);
  assert.equal((await rename(member, '김밥', candidate.id + 100)).status, 404);
  assert.equal((await rename(member, '토스트')).status, 204);
  assert.equal((await rename(member, '김밥')).status, 204);
  const names = async () => (await read(member)).candidates.map(({ name }) => name).sort();
  assert.deepEqual(await names(), ['국밥', '김밥']);

  // Withdrawing removes only the member's own menu, and a new one can follow until the round closes.
  const withdraw = (account, id) => request(`/teams/${team.id}/meetings/${meeting.id}/meal/candidates/${id}`,
    { method: 'DELETE', cookie: account.cookie });
  const { id: leaderMenu } = (await read(leader)).candidates.find(({ submittedBy }) => submittedBy === leader.id);
  assert.equal((await withdraw(member, leaderMenu)).body.code, 'MEAL_OWNER_REQUIRED');
  assert.equal((await withdraw(leader, leaderMenu)).status, 204);
  assert.deepEqual(await names(), ['김밥']);
  assert.deepEqual((await read(member)).skippedUserIds, [leader.id]);
  assert.equal((await post(leader, '/candidates', { name: '라면' })).status, 201);
  assert.deepEqual((await read(member)).skippedUserIds, []);
  assert.deepEqual(await names(), ['김밥', '라면']);

  assert.equal((await post(leader, '/close')).status, 204);
  assert.equal((await rename(member, '냉면')).body.code, 'MEAL_STATE_CONFLICT');
  assert.equal((await withdraw(member, candidate.id)).body.code, 'MEAL_STATE_CONFLICT');
  assert.deepEqual(await names(), ['김밥', '라면']);
});

test('취소된 약속의 모든 식사 요청을 409로 거절한다', async (t) => {
  const { db, request, leader, createUnconfirmed } = await fixture(t);
  const { id, path } = await createUnconfirmed();
  const { id: candidateId } = db.prepare(
    "INSERT INTO meal_candidates (meeting_id, submitted_by, name) VALUES (?, ?, '국수') RETURNING id",
  ).get(id, leader.id);
  db.prepare("UPDATE meetings SET state = 'CANCELED', canceled_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  for (const [suffix, data] of [
    [''], ['/recommendation', {}], ['/candidates', { name: '냉면' }], ['/skip', {}], ['/close', {}], ['/open-voting', {}],
    ['/votes', { candidateId }], ['/finalize-random', {}], ['/reroll', {}], ['/reopen', {}], ['/finalize-vote', {}],
  ]) {
    const response = await request(`${path}${suffix}`, { cookie: leader.cookie, data });
    assert.equal(response.status, 409, suffix);
    assert.equal(response.body.code, 'MEETING_CANCELED');
  }
  for (const [method, data] of [['PATCH', { name: '냉면' }], ['DELETE']]) {
    const response = await request(`${path}/candidates/${candidateId}`, { method, cookie: leader.cookie, data });
    assert.deepEqual([response.status, response.body.code], [409, 'MEETING_CANCELED'], method);
  }
  assert.equal(db.prepare('SELECT count(*) AS count FROM meal_candidates').get().count, 1);
});

test('확정 시간 내내 참여하는 팀원만 후보를 내고 비참여 팀원은 조회만 한다', async (t) => {
  const { db, request, leader, member, createUnconfirmed, confirm, propose } = await fixture(t);
  for (const size of [0, 1]) {
    const { id: meetingId, path } = await createUnconfirmed();
    await confirm({ path }, [[leader, 2], [member, size]]);
    const read = async (account) => (await request(path, { cookie: account.cookie })).body.meal;

    const rejected = await request(`${path}/candidates`, { cookie: member.cookie, data: { name: '냉면' } });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.body.code, 'MEAL_ATTENDEE_REQUIRED');
    const skipped = await request(`${path}/skip`, { cookie: member.cookie, data: {} });
    assert.equal(skipped.body.code, 'MEAL_ATTENDEE_REQUIRED');
    // A menu proposed before the confirmation stays in the roulette.
    const { id: ownId } = db.prepare(
      "INSERT INTO meal_candidates (meeting_id, submitted_by, name) VALUES (?, ?, '국수') RETURNING id",
    ).get(meetingId, member.id);
    assert.deepEqual((await read(member)).candidates.map(({ id, name }) => [id, name]), [[ownId, '국수']]);
    assert.equal((await read(member)).canPropose, false);
    assert.equal((await read(leader)).canPropose, true);

    const proposed = [ownId, (await propose(leader, '국밥', path)).id];
    for (const action of ['/close', '/finalize-random']) {
      assert.equal((await request(`${path}${action}`, { cookie: leader.cookie, data: {} })).status, 204);
    }
    const meal = await read(member);
    assert.deepEqual(meal.candidates.map(({ id }) => id), proposed);
    assert.ok(proposed.includes(meal.result.candidateId));
    assert.deepEqual(meal.result, (await read(leader)).result);
  }
});
