import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

function createTempDbDirectory() {
  const dir = mkdtempSync(join(tmpdir(), 'what-to-eat-stage3-'));
  return {
    path: join(dir, 'app.sqlite'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

async function startApp(t, dbPath = ':memory:') {
  const db = openDb(dbPath);
  const server = createApp({ db, secureCookie: false }).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

  return {
    db,
    async request(path, { cookie, data, method = data === undefined ? 'GET' : 'POST', fetchSite } = {}) {
      const headers = new Headers();
      if (cookie) headers.set('Cookie', cookie);
      if (data !== undefined) headers.set('Content-Type', 'application/json');
      if (fetchSite) headers.set('Sec-Fetch-Site', fetchSite);
      const response = await fetch(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(data) });
      return {
        status: response.status,
        body: response.status === 204 ? undefined : await response.json(),
        cookie: response.headers.get('set-cookie')?.split(';')[0],
      };
    },
  };
}

async function fixture(t, dbPath) {
  const { db, request } = await startApp(t, dbPath);
  async function register(username, displayName) {
    const response = await request('/auth/register', {
      data: { username, displayName, password: 'stage3-test-password' },
    });
    assert.equal(response.status, 201);
    return { ...response.body.user, cookie: response.cookie };
  }
  const [leader, member, outsider] = await Promise.all([
    register('team_leader', '팀장'), register('team_member', '팀원'), register('outsider', '다른 팀장'),
  ]);
  async function createTeam(account, name) {
    const response = await request('/teams', { cookie: account.cookie, data: { name } });
    assert.equal(response.status, 201);
    return response.body.team;
  }
  const team = await createTeam(leader, '설계팀');
  const otherTeam = await createTeam(outsider, '다른 팀');
  const joined = await request('/teams/join', { cookie: member.cookie, data: { inviteCode: team.inviteCode } });
  assert.equal(joined.status, 201);

  async function createMeeting(account = leader, teamId = team.id) {
    const path = `/teams/${teamId}/meetings`;
    const response = await request(path, { cookie: account.cookie, data: { title: '주간 회의' } });
    assert.equal(response.status, 201);
    const id = response.body.meeting.id;
    return { id, path: `${path}/${id}/meal` };
  }
  const meeting = await createMeeting();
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
  return { db, request, leader, member, outsider, team, otherTeam, meeting, createMeeting, send, post, propose, openVoting, read };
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
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
      assert.deepEqual(db.prepare('SELECT meeting_id, state FROM meal_decisions ORDER BY meeting_id')
        .all().map(({ meeting_id, state }) => [meeting_id, state]), [[3, 'COLLECTING'], [8, 'COLLECTING']]);
      assert.equal(db.prepare('SELECT title FROM meetings WHERE id = 3').get().title, '기존 회의');
      assert.throws(() => db.exec('INSERT INTO meal_decisions (meeting_id) VALUES (3)'), /UNIQUE constraint failed/);
    } finally {
      db.close();
    }
  }
});

test('팀원이 직입력과 기본 목록 추천으로 후보를 내고 작성자만 마감 전에 수정·삭제한다', async (t) => {
  const { request, leader, member, outsider, otherTeam, meeting, send, post, propose, read } = await fixture(t);
  assert.deepEqual(await read(member), { state: 'COLLECTING', candidates: [], votedCandidateId: null, result: null });
  assert.equal((await send()).status, 401);
  assert.equal((await send(outsider)).status, 403);
  assert.equal((await post(outsider, '/candidates', { name: '비빔면' })).status, 403);
  assert.equal((await request(`/teams/${otherTeam.id}/meetings/${meeting.id}/meal`, { cookie: outsider.cookie })).status, 404);
  assert.equal((await post(member, '/close')).status, 403);
  assert.equal((await post(leader, '/close')).body.code, 'MEAL_CANDIDATES_REQUIRED');
  assert.equal((await post(member, '/candidates', { name: '   ' })).status, 400);

  const direct = await propose(member, '  비빔면  ');
  assert.equal(direct.name, '비빔면');
  const recommendation = await post(member, '/recommendation');
  assert.equal(recommendation.status, 200);
  assert.ok(['비빔밥', '제육볶음', '김치찌개', '순두부찌개', '국밥', '돈가스',
    '짜장면', '쌀국수', '초밥', '파스타', '햄버거', '카레'].includes(recommendation.body.name));
  assert.equal((await read(member)).candidates.length, 1);
  const recommended = await propose(member, recommendation.body.name);
  assert.equal(recommended.name, recommendation.body.name);
  assert.notEqual(direct.id, recommended.id);

  const directPath = `/candidates/${direct.id}`;
  const change = { method: 'PATCH', data: { name: '냉면' } };
  const remove = { method: 'DELETE' };
  assert.equal((await send(leader, directPath, change)).body.code, 'MEAL_CANDIDATE_OWNER_REQUIRED');
  assert.equal((await send(leader, directPath, remove)).status, 403);
  for (const action of [change, remove]) {
    assert.equal((await send(member, directPath, { ...action, fetchSite: 'cross-site' })).body.code, 'CROSS_ORIGIN_REQUEST');
  }
  const extra = await propose(member, '삭제할 후보');
  assert.equal((await send(member, `/candidates/${extra.id}`, remove)).status, 204);
  assert.equal((await send(member, directPath, change)).status, 204);
  assert.deepEqual((await read(leader)).candidates.map(({ name }) => name), ['냉면', recommended.name]);

  assert.equal((await post(leader, '/close')).status, 204);
  assert.equal((await read(member)).state, 'CLOSED');
  assert.equal((await post(member, '/open-voting')).status, 403);
  assert.equal((await post(member, '/finalize-random')).status, 403);
  for (const response of [
    await post(member, '/candidates', { name: '늦은 제안' }),
    await send(member, directPath, change),
    await send(member, directPath, remove),
    await post(member, '/recommendation'),
  ]) {
    assert.equal(response.status, 409);
    assert.equal(response.body.code, 'MEAL_STATE_CONFLICT');
  }
  assert.deepEqual((await read(leader)).candidates.map(({ name }) => name), ['냉면', recommended.name]);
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

  assert.throws(() => db.prepare('INSERT INTO meal_votes VALUES (?, ?, ?)').run(meeting.id, leader.id, foreignCandidate.id),
    /FOREIGN KEY constraint failed/);
});

test('투표가 동률이면 팀장이 현재 공동 1위 중에서만 선택할 수 있다', async (t) => {
  const { leader, member, post, propose, openVoting, read } = await fixture(t);
  const first = await propose(member, '김치찜');
  const second = await propose(leader, '감자탕');
  const unvoted = await propose(leader, '볶음밥');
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
