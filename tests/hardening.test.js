import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { openDb } from '../src/db.js';
import { assertSchemaVersion, createTempDbDirectory, meetingFixture, password, startApp, startFileApp } from './helpers.js';

const schedule = {
  title: 'Weekly Sync', kind: 'TEAM_MEETING', dateMode: 'RANGE',
  dateStart: '2099-01-01', dateEnd: '2099-01-02',
  dayStartMin: 540, dayEndMin: 660, durationMin: 60, deadlineAt: '2099-01-01T08:00:00+09:00',
};
const a = '2099-01-01T00:00:00.000Z';
const b = '2099-01-01T00:30:00.000Z';

function expect(response, status, code) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  if (code) assert.equal(response.body.code, code);
  return response.body;
}

// The leader is available at a and b, the member answers without any slot.
async function fixture(t, { state = 'RECRUITING', dbPath } = {}) {
  const context = await meetingFixture(t, dbPath);
  const { db, request, leader, member, team } = context;
  const root = `/teams/${team.id}/meetings`;
  const send = (account, path, data, method) => request(path, { cookie: account?.cookie, data, method });
  const create = (changes = {}, teamRoot = root, account = leader) =>
    send(account, teamRoot, { ...schedule, ...changes });
  const { id } = expect(await create(), 201).meeting;
  const path = `${root}/${id}`;
  const board = `/teams/${team.id}/posts`;
  const put = (account, slots) => send(account, `${path}/time/availability`, { slots }, 'PUT');
  const time = async (account = leader) => expect(await send(account, `${path}/time`), 200).time;
  const count = (table, meetingId = id) =>
    db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE meeting_id = ?`).get(meetingId).n;
  const postCount = () => db.prepare('SELECT COUNT(*) AS n FROM posts').get().n;
  const meetingCount = () => db.prepare('SELECT COUNT(*) AS n FROM meetings').get().n;

  if (state !== 'RECRUITING') {
    expect(await put(leader, [a, b]), 204);
    expect(await put(member, []), 204);
    if (state === 'CANCELED') {
      expect(await send(leader, `${path}/time/cancel`, {}), 204);
    } else {
      expect(await send(leader, `${path}/time/close`, {}), 204);
      if (state === 'CONFIRMED') expect(await send(leader, `${path}/time/confirm`, { startAt: a }), 204);
    }
  }
  return { ...context, root, id, path, board, send, create, put, time, count, postCount, meetingCount };
}

describe('1. normal flow', () => {
  test('from registration to a comment on the team board', async t => {
    const { request, register } = await startApp(t);
    await register('leader1', '팀장');
    const login = await request('/auth/login', { data: { username: 'leader1', password } });
    expect(login, 200);
    const leader = login.cookie;
    const member = (await register('member1', '팀원')).cookie;
    const { team } = expect(await request('/teams', { cookie: leader, data: { name: '설계팀' } }), 201);
    expect(await request('/teams/join', { cookie: member, data: { inviteCode: team.inviteCode } }), 201);
    const { meeting } = expect(await request(`/teams/${team.id}/meetings`, { cookie: leader, data: schedule }), 201);
    const path = `/teams/${team.id}/meetings/${meeting.id}`;
    const board = `/teams/${team.id}/posts`;

    for (const [cookie, slots] of [[leader, [a, b]], [member, []]]) {
      expect(await request(`${path}/time/availability`, { method: 'PUT', cookie, data: { slots } }), 204);
    }
    const { time } = expect(await request(`${path}/time`, { cookie: member }), 200);
    assert.equal(time.responseCount, 2);
    assert.deepEqual(time.mySlots, []);
    assert.ok(time.members.every(user => user.responded));
    expect(await request(`${path}/time/close`, { cookie: leader, data: {} }), 204);
    expect(await request(`${path}/time/confirm`, { cookie: leader, data: { startAt: a } }), 204);

    expect(await request(`${path}/meal/candidates`, { cookie: leader, data: { name: '비빔밥' } }), 201);
    expect(await request(`${path}/meal/close`, { cookie: leader, data: {} }), 204);
    expect(await request(`${path}/meal/finalize-random`, { cookie: leader, data: {} }), 204);
    const { meal } = expect(await request(`${path}/meal`, { cookie: member }), 200);
    assert.equal(meal.result.name, '비빔밥');
    assert.equal(meal.result.method, 'RANDOM');

    const { post } = expect(await request(board, {
      cookie: leader, data: { title: '장소 안내', body: '정문에서 만나요.' },
    }), 201);
    expect(await request(`${board}/${post.id}/comments`, { cookie: member, data: { body: '확인했어요.' } }), 201);
    const read = expect(await request(`${board}/${post.id}`, { cookie: leader }), 200);
    assert.deepEqual(read.comments.map(comment => comment.body), ['확인했어요.']);
  });

  test('an answer without slots differs from no answer and can be replaced', async t => {
    const { leader, member, team, path, send, put, time } = await fixture(t);
    async function summaries(account) {
      const list = expect(await send(account, `/teams/${team.id}`), 200);
      const detail = expect(await send(account, path), 200);
      return [list.meetings[0], detail.meeting].map(item => [item.responseCount, item.myResponded]);
    }
    assert.deepEqual(await summaries(member), [[0, false], [0, false]]);

    for (const [slots, mySlots] of [[[], []], [[a, b], [a, b]], [[], []]]) {
      expect(await put(member, slots), 204);
      const current = await time(member);
      assert.deepEqual(current.mySlots, mySlots);
      assert.equal(current.responseCount, 1);
      assert.deepEqual(current.members.filter(user => user.responded).map(user => user.id), [member.id]);
      assert.deepEqual(await summaries(member), [[1, true], [1, true]]);
      assert.deepEqual(await summaries(leader), [[1, false], [1, false]]);
    }
    assert.deepEqual((await time()).priorities, []);
  });
});

describe('2. authentication and authorization', () => {
  test('requests without a login get 401 and outsiders get 403', async t => {
    const { outsider, root, path, board, send, count, postCount, meetingCount } = await fixture(t, { state: 'CONFIRMED' });
    const before = meetingCount();
    for (const [target, data, method] of [
      [path], [`${path}/time`], [`${path}/meal`], [board], [root, schedule],
      [`${path}/time/availability`, { slots: [a] }, 'PUT'], [`${path}/time/cancel`, {}],
      [`${path}/meal/candidates`, { name: '국밥' }], [board, { title: 't', body: 'b' }],
      [path, undefined, 'DELETE'],
    ]) {
      expect(await send(undefined, target, data, method), 401);
      expect(await send(outsider, target, data, method), 403, 'TEAM_FORBIDDEN');
    }
    assert.equal(meetingCount(), before);
    assert.equal(count('meal_candidates'), 0);
    assert.equal(postCount(), 0);
  });

  test('a member cannot close, confirm, cancel or delete a meeting of someone else', async t => {
    const open = await fixture(t);
    const { member, path, send } = open;
    for (const [target, data, method] of [
      [`${path}/time/close`, {}], [`${path}/time/confirm`, { startAt: a }], [`${path}/time/cancel`, {}],
      [path, undefined, 'DELETE'], [`${path}/meal/close`, {}], [`${path}/meal/reopen`, {}],
      [`${path}/meal/finalize-random`, {}], [`${path}/meal/reroll`, {}],
      [`${path}/meal/open-voting`, {}], [`${path}/meal/finalize-vote`, {}],
    ]) {
      expect(await send(member, target, data, method), 403, 'MEETING_MANAGER_REQUIRED');
    }
    assert.equal((await open.time()).state, 'RECRUITING');
    assert.equal(expect(await send(member, path), 200).canManage, false);
  });

  test('a member cannot manage the meeting of another member', async t => {
    const { member, outsider, team, root, send } = await fixture(t);
    expect(await send(outsider, '/teams/join', { inviteCode: team.inviteCode }), 201);
    const { id } = expect(await send(member, root, { ...schedule, title: 'Own' }), 201).meeting;
    assert.equal(expect(await send(outsider, `${root}/${id}`), 200).canManage, false);
    for (const action of ['time/close', 'time/cancel', 'meal/close', 'meal/open-voting']) {
      expect(await send(outsider, `${root}/${id}/${action}`, {}), 403, 'MEETING_MANAGER_REQUIRED');
    }
  });

  test('a menu can be changed only through its own meeting and by someone who still attends', async t => {
    const { leader, member, outsider, root, path, send, create, put, count } = await fixture(t);
    const { candidate } = expect(await send(member, `${path}/meal/candidates`, { name: '국밥' }), 201);
    const other = expect(await create({ title: 'Other' }), 201).meeting.id;
    const menu = (meetingPath) => `${meetingPath}/meal/candidates/${candidate.id}`;
    const changes = [[{ name: '냉면' }, 'PATCH'], [undefined, 'DELETE']];
    for (const change of changes) {
      expect(await send(undefined, menu(path), ...change), 401);
      expect(await send(outsider, menu(path), ...change), 403, 'TEAM_FORBIDDEN');
      expect(await send(member, menu(`${root}/${other}`), ...change), 404, 'MEAL_CANDIDATE_NOT_FOUND');
    }
    // The time is confirmed without the member, who proposed a menu before.
    expect(await put(leader, [a, b]), 204);
    expect(await put(member, []), 204);
    expect(await send(leader, `${path}/time/close`, {}), 204);
    expect(await send(leader, `${path}/time/confirm`, { startAt: a }), 204);
    for (const change of changes) {
      expect(await send(member, menu(path), ...change), 403, 'MEAL_ATTENDEE_REQUIRED');
    }
    assert.equal(count('meal_candidates'), 1);
  });

  test('confirmation excludes absent proposals from the list, closing and drawing', async t => {
    const { leader, member, path, send } = await fixture(t, { state: 'CLOSED' });
    const meal = path + '/meal';
    expect(await send(member, meal + '/candidates', { name: '피자' }), 201);
    expect(await send(leader, path + '/time/confirm', { startAt: a }), 204);
    assert.deepEqual(expect(await send(leader, meal), 200).meal.candidates, []);
    expect(await send(leader, meal + '/close', {}), 409, 'MEAL_CANDIDATES_REQUIRED');
    expect(await send(leader, meal + '/candidates', { name: '국밥' }), 201);
    expect(await send(leader, meal + '/close', {}), 204);
    expect(await send(leader, meal + '/finalize-random', {}), 204);
    assert.equal(expect(await send(leader, meal), 200).meal.result.name, '국밥');
  });

  test('a vote for an absent proposal no longer counts and can move to an attendee menu', async t => {
    const { leader, member, path, send } = await fixture(t, { state: 'CLOSED' });
    const meal = path + '/meal';
    const absent = expect(await send(member, meal + '/candidates', { name: '피자' }), 201).candidate.id;
    const kept = expect(await send(leader, meal + '/candidates', { name: '국밥' }), 201).candidate.id;
    expect(await send(leader, meal + '/close', {}), 204);
    expect(await send(leader, meal + '/open-voting', {}), 204);
    expect(await send(leader, meal + '/votes', { candidateId: absent }), 204);
    expect(await send(leader, path + '/time/confirm', { startAt: a }), 204);
    assert.equal(expect(await send(leader, meal), 200).meal.votedCandidateId, null);
    expect(await send(leader, meal + '/votes', { candidateId: absent }), 404, 'MEAL_CANDIDATE_NOT_FOUND');
    expect(await send(leader, meal + '/votes', { candidateId: kept }), 204);
    expect(await send(leader, meal + '/votes', { candidateId: kept }), 409, 'MEAL_ALREADY_VOTED');
    assert.equal(expect(await send(leader, meal), 200).meal.votedCandidateId, kept);
  });

  for (const decided of [false, true]) {
    test(`an absent-only round rejects a draw after confirmation (decided: ${decided})`, async t => {
      const { leader, member, path, send } = await fixture(t, { state: 'CLOSED' });
      const meal = path + '/meal';
      expect(await send(member, meal + '/candidates', { name: '피자' }), 201);
      expect(await send(leader, meal + '/close', {}), 204);
      if (decided) expect(await send(leader, meal + '/finalize-random', {}), 204);
      const before = expect(await send(leader, meal), 200).meal.result;
      expect(await send(leader, path + '/time/confirm', { startAt: a }), 204);
      expect(await send(leader, meal + (decided ? '/reroll' : '/finalize-random'), {}), 409, 'MEAL_CANDIDATES_REQUIRED');
      assert.deepEqual(expect(await send(leader, meal), 200).meal.result, before);
      expect(await send(leader, meal + '/reopen', {}), 204);
    });
  }

  test('a member creates a meeting and manages it, and so does the leader', async t => {
    const { leader, member, root, send } = await fixture(t);
    const create = async title => `${root}/${expect(await send(member, root, { ...schedule, title }), 201).meeting.id}`;
    const own = await create('Own');
    for (const account of [leader, member]) assert.equal(expect(await send(account, own), 200).canManage, true);
    expect(await send(member, `${own}/time/availability`, { slots: [a, b] }, 'PUT'), 204);
    expect(await send(member, `${own}/time/close`, {}), 204);
    expect(await send(member, `${own}/time/confirm`, { startAt: a }), 204);
    expect(await send(member, `${own}/meal/candidates`, { name: '국밥' }), 201);
    for (const action of ['close', 'finalize-random', 'reroll', 'reopen']) {
      expect(await send(member, `${own}/meal/${action}`, {}), 204);
    }
    expect(await send(member, own, undefined, 'DELETE'), 204);
    const other = await create('Other');
    expect(await send(leader, `${other}/time/cancel`, {}), 204);
    expect(await send(leader, other, undefined, 'DELETE'), 204);
  });

  test('only the author edits a post or comment and only an attendee proposes a meal', async t => {
    const { leader, member, path, board, send, count } = await fixture(t, { state: 'CONFIRMED' });
    const { post } = expect(await send(leader, board, { title: 't', body: 'b' }), 201);
    const { comment } = expect(await send(member, `${board}/${post.id}/comments`, { body: 'mine' }), 201);
    expect(await send(member, `${board}/${post.id}`, { title: 'changed' }, 'PATCH'), 403, 'AUTHOR_REQUIRED');
    expect(await send(member, `${board}/${post.id}`, undefined, 'DELETE'), 403, 'AUTHOR_REQUIRED');
    const commentPath = `${board}/comments/${comment.id}`;
    expect(await send(leader, commentPath, { body: 'changed' }, 'PATCH'), 403, 'AUTHOR_REQUIRED');
    expect(await send(leader, commentPath, undefined, 'DELETE'), 403, 'AUTHOR_REQUIRED');
    const { comments } = expect(await send(member, `${board}/${post.id}`), 200);
    assert.deepEqual(comments.map(item => item.body), ['mine']);

    // The member answered that no time is possible.
    expect(await send(member, `${path}/meal/candidates`, { name: '국밥' }), 403, 'MEAL_ATTENDEE_REQUIRED');
    assert.equal(count('meal_candidates'), 0);
  });
});

describe('3. input and state errors', () => {
  test('invalid input gets 400 and changes nothing', async t => {
    const { leader, path, board, send, create, put, time, count, postCount, meetingCount } = await fixture(t, { state: 'CONFIRMED' });
    const before = meetingCount();
    for (const changes of [{ title: ' ' }, { durationMin: 45 }, { dateEnd: '2098-12-31' }, { deadlineAt: 'soon' }]) {
      expect(await create(changes), 400, 'INVALID_INPUT');
    }
    assert.equal(meetingCount(), before);
    for (const name of [undefined, ' ', 'x'.repeat(81)]) {
      expect(await send(leader, `${path}/meal/candidates`, { name }), 400, 'INVALID_INPUT');
    }
    expect(await send(leader, board, { title: '', body: 'b' }), 400, 'INVALID_INPUT');
    assert.equal(count('meal_candidates'), 0);
    assert.equal(postCount(), 0);
    expect(await put(leader, []), 409, 'TIME_STATE_CONFLICT');
    assert.deepEqual((await time()).mySlots, [a, b]);
  });

  test('a rejected answer is not recorded as a response', async t => {
    const { member, put, time, count } = await fixture(t);
    for (const slots of [undefined, 'none', ['bad'], ['2099-01-05T00:00:00Z']]) {
      expect(await put(member, slots), 400, 'INVALID_INPUT');
    }
    assert.equal(count('time_responses'), 0);
    assert.equal((await time()).responseCount, 0);
  });

  test('a meeting cannot be deleted before the confirmation', async t => {
    for (const state of ['RECRUITING', 'CLOSED']) {
      const { leader, path, send, time } = await fixture(t, { state });
      expect(await send(leader, path, undefined, 'DELETE'), 409, 'MEETING_STATE_CONFLICT');
      assert.equal((await time()).state, state);
    }
  });

  test('a time for one person cannot be confirmed when others can meet', async t => {
    const { leader, member, path, send, put, time } = await fixture(t);
    const c = '2099-01-01T01:00:00.000Z';
    expect(await put(leader, [a, b, c]), 204);
    expect(await put(member, [a, b]), 204);
    expect(await send(leader, `${path}/time/close`, {}), 204);
    expect(await send(leader, `${path}/time/confirm`, { startAt: b }), 409, 'TIME_NOT_AVAILABLE');
    assert.equal((await time()).state, 'CLOSED');
    assert.equal((await time()).result, null);
  });

  test('confirmed and canceled meetings reject every time change', async t => {
    for (const state of ['CONFIRMED', 'CANCELED']) {
      const { leader, member, path, send, put, time } = await fixture(t, { state });
      const before = await time();
      for (const action of ['close', 'confirm', 'cancel']) {
        expect(await send(leader, `${path}/time/${action}`, { startAt: a }), 409, 'TIME_STATE_CONFLICT');
      }
      for (const slots of [[], [a]]) expect(await put(member, slots), 409, 'TIME_STATE_CONFLICT');
      assert.deepEqual(await time(), before);
      assert.equal(before.state, state);
    }
  });
});

describe('4. duplicate requests', () => {
  test('joining twice gets 409 and keeps one membership', async t => {
    const { db, member, team, send } = await fixture(t);
    expect(await send(member, '/teams/join', { inviteCode: team.inviteCode }), 409, 'ALREADY_JOINED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members WHERE team_id = ?').get(team.id).n, 2);
  });

  test('ten wrong invite codes block only that account for a minute', async t => {
    const { team, member, outsider, send } = await fixture(t);
    const guess = (account, inviteCode) => send(account, '/teams/join', { inviteCode });
    for (let i = 0; i < 10; i += 1) expect(await guess(outsider, 'WRONG2'), 404, 'INVITE_NOT_FOUND');
    expect(await guess(outsider, team.inviteCode), 429, 'TOO_MANY_ATTEMPTS');
    expect(await guess(member, 'WRONG2'), 404, 'INVITE_NOT_FOUND');
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 61_000);
    expect(await guess(outsider, team.inviteCode), 201);
  });

  test('repeating an answer keeps one response', async t => {
    const { member, put, count } = await fixture(t);
    for (const slots of [[a, b], []]) {
      for (let i = 0; i < 2; i += 1) expect(await put(member, slots), 204);
      assert.equal(count('availability'), slots.length);
      assert.equal(count('time_responses'), 1);
    }
  });

  test('members can propose the same menu and each proposal counts', async t => {
    const { leader, member, path, send, count } = await fixture(t);
    const candidates = `${path}/meal/candidates`;
    expect(await send(leader, candidates, { name: 'Pad  Thai' }), 201);
    expect(await send(member, candidates, { name: 'Pad  Thai' }), 201);
    expect(await send(member, candidates, { name: 'Pad  Thai' }), 409, 'MEAL_ALREADY_SUBMITTED');
    assert.equal(count('meal_candidates'), 2);
  });

  test('the same meal name is allowed in another meeting', async t => {
    const { db, leader, root, path, send, create } = await fixture(t, { state: 'CONFIRMED' });
    const other = expect(await create({ title: 'Other' }), 201).meeting.id;
    db.prepare("INSERT INTO meal_candidates (meeting_id, submitted_by, name) VALUES (?, ?, '국밥')").run(other, leader.id);
    expect(await send(leader, `${path}/meal/candidates`, { name: '국밥' }), 201);
    assert.notEqual(`${root}/${other}`, path);
  });

  test('a team name has 1 to 12 characters', async t => {
    const { send, team, leader } = await fixture(t);
    expect(await send(leader, '/teams', { name: '가'.repeat(12) }), 201);
    for (const name of [' ', '가'.repeat(13)]) {
      expect(await send(leader, '/teams', { name }), 400, 'INVALID_INPUT');
      expect(await send(leader, `/teams/${team.id}`, { name }, 'PATCH'), 400, 'INVALID_INPUT');
    }
  });

  test('a meeting title has 1 to 16 characters', async t => {
    const { create } = await fixture(t);
    expect(await create({ title: '가'.repeat(16) }), 201);
    for (const title of [' ', '가'.repeat(17)]) expect(await create({ title }), 400, 'INVALID_INPUT');
  });

  test('a repeated title-only request has one meeting despite a generated deadline', async t => {
    const { leader, root, send, meetingCount } = await fixture(t);
    const before = meetingCount();
    const create = () => send(leader, root, { title: 'Quick meeting' });
    expect(await create(), 201);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(await create(), 409, 'DUPLICATE_MEETING');
    assert.equal(meetingCount(), before + 1);
  });

  test('an identical meeting is rejected for 30 seconds only', async t => {
    const { db, id, outsider, otherTeam, create, meetingCount } = await fixture(t);
    const before = meetingCount();
    for (const title of [schedule.title, '  weekly   SYNC ']) {
      expect(await create({ title }), 409, 'DUPLICATE_MEETING');
    }
    // The same instant written with another offset is still a duplicate.
    expect(await create({ deadlineAt: '2098-12-31T23:00:00Z' }), 409, 'DUPLICATE_MEETING');
    assert.equal(meetingCount(), before);

    const different = [
      { title: 'Retro' }, { kind: 'CASUAL' }, { dateEnd: '2099-01-03' }, { dateStart: '2099-01-02' },
      { dayStartMin: 510 }, { dayEndMin: 690 }, { durationMin: 90 }, { deadlineAt: '2099-01-01T08:01:00+09:00' },
    ];
    for (const changes of different) expect(await create(changes), 201);
    expect(await create({}, `/teams/${otherTeam.id}/meetings`, outsider), 201);

    db.prepare('UPDATE meetings SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 31_000).toISOString(), id);
    expect(await create(), 201);
    assert.equal(meetingCount(), before + different.length + 2);
  });

  test('picked dates are compared as a set', async t => {
    const { create } = await fixture(t);
    const pick = dates => create({ dateMode: 'PICK', dates });
    expect(await pick(['2099-01-01', '2099-01-03', '2099-01-09']), 201);
    expect(await pick(['2099-01-09', '2099-01-01', '2099-01-03']), 409, 'DUPLICATE_MEETING');
    expect(await pick(['2099-01-01', '2099-01-04', '2099-01-09']), 201);
  });

  test('simultaneous creations and confirmations succeed once', async t => {
    const temp = createTempDbDirectory();
    const { leader, root, path, send, put, count, meetingCount } = await fixture(t, { dbPath: temp.path });
    const second = await startFileApp(t, temp.path);
    t.after(temp.cleanup);
    async function both(target, data) {
      const responses = await Promise.all([
        send(leader, target, data), second.request(target, { cookie: leader.cookie, data }),
      ]);
      return responses.map(response => response.status).sort();
    }
    const before = meetingCount();
    assert.deepEqual(await both(root, { ...schedule, title: 'Double click' }), [201, 409]);
    assert.equal(meetingCount(), before + 1);

    expect(await put(leader, [a, b]), 204);
    expect(await send(leader, `${path}/time/close`, {}), 204);
    assert.deepEqual(await both(`${path}/time/confirm`, { startAt: a }), [204, 409]);
    assert.equal(count('time_results'), 1);
    expect(await send(leader, `${path}/time/confirm`, { startAt: a }), 409, 'TIME_STATE_CONFLICT');
  });
});

describe('5. failures in the middle of an operation', () => {
  function failOn(t, db, event) {
    const log = t.mock.method(console, 'error', () => {});
    db.exec(`CREATE TRIGGER forced BEFORE ${event} BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
    return () => {
      assert.match(log.mock.calls.at(-1).arguments[0].message, /forced failure/);
      db.exec('DROP TRIGGER forced');
    };
  }

  test('a failed answer keeps the previous slots', async t => {
    const { db, member, put, time } = await fixture(t);
    expect(await put(member, [a, b]), 204);
    const before = await time(member);
    const recover = failOn(t, db, 'UPDATE ON time_responses');
    expect(await put(member, []), 500, 'INTERNAL_ERROR');
    recover();
    assert.deepEqual(await time(member), before);
    expect(await put(member, []), 204);
  });

  test('a failed confirmation keeps the closed state', async t => {
    const { db, leader, path, send, time } = await fixture(t, { state: 'CLOSED' });
    const before = await time();
    const recover = failOn(t, db, 'INSERT ON time_results');
    expect(await send(leader, `${path}/time/confirm`, { startAt: a }), 500, 'INTERNAL_ERROR');
    recover();
    assert.deepEqual(await time(), before);
    expect(await send(leader, `${path}/time/confirm`, { startAt: a }), 204);
  });

  test('a failed creation leaves no meeting and does not block a retry', async t => {
    const { db, create, meetingCount } = await fixture(t);
    const before = meetingCount();
    const recover = failOn(t, db, 'INSERT ON meal_decisions');
    expect(await create({ title: 'Retry' }), 500, 'INTERNAL_ERROR');
    recover();
    assert.equal(meetingCount(), before);
    expect(await create({ title: 'Retry' }), 201);
  });

  test('a failed meeting deletion keeps the responses, a successful one removes them', async t => {
    const { db, leader, path, send, count } = await fixture(t, { state: 'CONFIRMED' });
    const recover = failOn(t, db, 'DELETE ON meetings');
    expect(await send(leader, path, undefined, 'DELETE'), 500, 'INTERNAL_ERROR');
    recover();
    assert.deepEqual(['time_responses', 'availability', 'time_results'].map(table => count(table)), [2, 2, 1]);
    expect(await send(leader, path, undefined, 'DELETE'), 204);
    assert.equal(count('time_responses'), 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });

  test('a failed post deletion keeps the post and its comments', async t => {
    const { db, leader, member, board, send } = await fixture(t, { state: 'CONFIRMED' });
    const { post } = expect(await send(leader, board, { title: 't', body: 'b' }), 201);
    const postPath = `${board}/${post.id}`;
    expect(await send(member, `${postPath}/comments`, { body: 'reply' }), 201);
    const before = expect(await send(leader, postPath), 200);
    const recover = failOn(t, db, 'DELETE ON comments');
    expect(await send(leader, postPath, undefined, 'DELETE'), 500, 'INTERNAL_ERROR');
    recover();
    assert.deepEqual(expect(await send(leader, postPath), 200), before);
    expect(await send(leader, postPath, undefined, 'DELETE'), 204);
  });

  test('upgrading version 4 keeps responders and posts and accepts an answer without slots', async t => {
    const temp = createTempDbDirectory();
    const old = new DatabaseSync(temp.path);
    try {
      for (const file of ['001-members-teams-meetings', '002-meal-decisions', '003-appointments-board', '004-meeting-dates']) {
        old.exec(readFileSync(new URL(`../db/migrations/${file}.sql`, import.meta.url), 'utf8'));
      }
      old.exec(`
        PRAGMA user_version = 4;
        INSERT INTO users (id, username, display_name, password_salt, password_hash)
          VALUES (1, 'old-leader', 'Leader', 's', 'h'), (2, 'old-member', 'Member', 's', 'h');
        INSERT INTO teams VALUES (1, 'Team', '0123456789ABCDEF01234567'), (2, 'Demo', 'DOEATDEMO2026');
        INSERT INTO team_members VALUES (1, 1, 'LEADER'), (1, 2, 'MEMBER');
        INSERT INTO meetings (id, team_id, created_by, title, date_start, date_end, deadline_at)
          VALUES (1, 1, 1, 'Old', '2099-01-01', '2099-01-01', '2098-12-31T00:00:00.000Z');
        INSERT INTO meal_decisions (meeting_id) VALUES (1);
        INSERT INTO availability VALUES (1, 1, 1, '${a}'), (1, 1, 1, '${b}');
        INSERT INTO posts (id, team_id, meeting_id, author_id, title, body) VALUES (5, 1, 1, 1, 'Old post', 'Body');
        INSERT INTO comments (id, team_id, meeting_id, post_id, author_id, body) VALUES (7, 1, 1, 5, 2, 'Old reply');
      `);
    } finally {
      old.close();
    }

    // Opening twice must not repeat the backfill.
    openDb(temp.path).close();
    const { db, request, register } = await startFileApp(t, temp.path);
    t.after(temp.cleanup);
    assertSchemaVersion(db);
    assert.deepEqual(db.prepare('SELECT team_id, meeting_id, user_id FROM time_responses').all().map(row => ({ ...row })),
      [{ team_id: 1, meeting_id: 1, user_id: 1 }]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM availability').get().n, 2);

    const { cookie } = await register('member2', '새팀원');
    const [{ invite_code: inviteCode }, demo] = db.prepare('SELECT invite_code FROM teams ORDER BY id').all();
    assert.equal(demo.invite_code, 'DEAT26');
    assert.match(inviteCode, /^[A-HJ-NP-Z2-9]{6}$/);
    expect(await request('/teams/join', { cookie, data: { inviteCode } }), 201);
    const { post, comments } = expect(await request('/teams/1/posts/5', { cookie }), 200);
    assert.equal(post.title, 'Old post');
    assert.deepEqual(comments.map(comment => [comment.id, comment.authorId, comment.body]), [[7, 2, 'Old reply']]);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const path = '/teams/1/meetings/1/time';
    assert.equal(expect(await request(path, { cookie }), 200).time.responseCount, 1);
    expect(await request(`${path}/availability`, { method: 'PUT', cookie, data: { slots: [] } }), 204);
    const { time } = expect(await request(path, { cookie }), 200);
    assert.deepEqual(time.members.map(user => user.responded), [true, false, true]);
  });
});
