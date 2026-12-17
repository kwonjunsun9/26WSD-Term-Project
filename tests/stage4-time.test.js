import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankStarts } from '../src/time.js';
import { createTempDbDirectory, meetingFixture, startFileApp } from './helpers.js';

const schedule = {
  title: 'Weekly', kind: 'TEAM_MEETING', dateMode: 'RANGE',
  dateStart: '2099-01-01', dateEnd: '2099-01-02',
  dayStartMin: 540, dayEndMin: 660, durationMin: 60, deadlineAt: '2099-01-01T19:00:00+09:00',
};
const a = '2099-01-01T00:00:00.000Z';
const b = '2099-01-01T00:30:00.000Z';
const c = '2099-01-01T01:00:00.000Z';
const d = '2099-01-01T01:30:00.000Z';

async function fixture(t, options = {}, dbPath) {
  const context = await meetingFixture(t, dbPath);
  const { request, leader, team } = context;
  const root = `/teams/${team.id}/meetings`;
  const create = changes => request(root, { cookie: leader.cookie, data: { ...schedule, ...changes } });
  const response = await create(options);
  assert.equal(response.status, 201);
  const id = response.body.meeting.id;
  const path = `${root}/${id}/time`;
  const put = (account, slots, extra = {}) =>
    request(`${path}/availability`, { method: 'PUT', cookie: account.cookie, data: { slots, ...extra } });
  const post = (action, startAt, account = leader) =>
    request(`${path}/${action}`, { cookie: account.cookie, data: { startAt } });
  async function read(account = leader) {
    const response = await request(path, { cookie: account.cookie });
    assert.equal(response.status, 200);
    return response.body.time;
  }
  return { ...context, create, id, path, put, post, read };
}

test('ranking intersects users over the entire duration without crossing days', () => {
  const available = new Map([[a, new Set([1, 2])], [b, new Set([2, 3])],
    [c, new Set([2, 3])], [d, new Set([4])]]);
  assert.deepEqual(rankStarts([[a, b], [c, d]], available, 60),
    [{ startAt: a, count: 1, userIds: [2], rank: 1 }]);
  assert.deepEqual(rankStarts([[a, b, c, d]], available, 90),
    [{ startAt: a, count: 1, userIds: [2], rank: 1 }]);
});

test('create, collect, close and confirm a full duration', async t => {
  const { leader, member, read, put, post } = await fixture(t, { headcount: 99 });
  const initial = await read();
  assert.equal(initial.state, 'RECRUITING');
  assert.equal(initial.kind, 'TEAM_MEETING');
  assert.equal(initial.headcount, 2);
  assert.equal(initial.responseCount, 0);
  assert.equal(initial.slots.length, 8);
  assert.equal(initial.deadlineAt, '2099-01-01T10:00:00.000Z');
  assert.equal((await put(leader, [a, b, c])).status, 204);
  assert.equal((await put(member, [a, b, d])).status, 204);
  const time = await read(member);
  assert.deepEqual(time.mySlots, [a, b, d]);
  assert.equal(time.responseCount, 2);
  assert.ok(time.members.every(user => user.responded));
  assert.deepEqual(time.slots.map(slot => slot.count), [2, 2, 1, 1, 0, 0, 0, 0]);
  assert.deepEqual(time.priorities.map(item => [item.startAt, item.count, item.rank]), [[a, 2, 1], [b, 1, 2]]);
  assert.equal((await post('confirm', a)).status, 409);
  assert.equal((await post('close')).status, 204);
  assert.equal((await read()).state, 'CLOSED');
  assert.equal((await put(leader, [])).status, 409);
  assert.equal((await post('confirm', b)).status, 409);
  assert.equal((await post('confirm', a)).status, 204);
  const confirmed = await read();
  assert.equal(confirmed.state, 'CONFIRMED');
  assert.equal(confirmed.result.startAt, a);
  assert.equal(confirmed.result.finalizedBy, leader.id);
  assert.deepEqual(new Set(confirmed.result.userIds), new Set([leader.id, member.id]));
  for (const action of ['close', 'confirm', 'cancel']) assert.equal((await post(action, a)).status, 409);
  assert.equal((await put(member, [])).status, 409);
});

test('reject invalid dates, kinds, times, durations and deadlines without creating a meeting', async t => {
  const { db, create } = await fixture(t);
  const count = () => db.prepare('SELECT count(*) AS n FROM meetings').get().n;
  const before = count();
  for (const changes of [
    { dateEnd: '2099-01-11' }, { dateEnd: '2098-12-31' }, { dateStart: '2098-02-30' },
    { dateStart: '2000-01-01', dateEnd: '2000-01-01' }, { dateMode: 'WEEK' }, { kind: 'WORK' },
    { dayEndMin: 510 }, { dayEndMin: 540 }, { dayStartMin: 545 }, { dayStartMin: -30 },
    { dayEndMin: 1470 }, { durationMin: 120 }, { durationMin: 0 }, { durationMin: 45 },
    { durationMin: 390, dayEndMin: 1440 }, { deadlineAt: '2000-01-01T00:00:00Z' },
    { deadlineAt: '2099-01-03T00:00:00+09:00' }, { deadlineAt: '2099-01-01T12:00' },
    { deadlineAt: undefined }, { dateMode: 'PICK', dates: [] },
    { dateMode: 'PICK', dates: [schedule.dateStart, schedule.dateStart] },
    { dateMode: 'PICK', dates: Array.from({ length: 11 }, (_, i) => `2099-01-${10 + i}`) },
  ]) {
    assert.equal((await create(changes)).status, 400, JSON.stringify(changes));
  }
  assert.equal(count(), before);
  for (const kind of [null, 'CASUAL', 'REGULAR', 'OTHER']) {
    assert.equal((await create({ kind, dateEnd: '2099-01-10' })).status, 201);
  }
  assert.equal((await create({ durationMin: 360, dayEndMin: 1440 })).status, 201);
});

test('PICK accepts non-consecutive dates and excludes gaps even within the bounds', async t => {
  const { request, team, id, member, read, put, create } = await fixture(t, {
    dateMode: 'PICK', dateStart: undefined, dateEnd: undefined, dates: ['2099-01-31', '2099-01-01'],
    deadlineAt: undefined, deadline_at: '2099-01-31T23:59:59+09:00',
  });
  const time = await read();
  assert.equal(time.dateMode, 'PICK');
  assert.deepEqual(time.dates, ['2099-01-01', '2099-01-31']);
  const list = (await request(`/teams/${team.id}`, { cookie: member.cookie })).body.meetings;
  assert.deepEqual(list.find(meeting => meeting.id === id).dates, time.dates);
  const ranges = list.filter(meeting => meeting.dateMode === 'RANGE');
  assert.ok(ranges.length > 0 && ranges.every(meeting => meeting.dates === null));
  assert.equal(time.slots.length, 8);
  assert.equal((await put(member, [a, '2099-01-31T09:30:00+09:00'])).status, 204);
  assert.equal((await put(member, ['2099-01-02T09:30:00+09:00'])).status, 400);
  assert.deepEqual((await read(member)).mySlots, [a, '2099-01-31T00:30:00.000Z']);
  assert.equal((await create({ dateMode: 'PICK', dates: ['2099-01-01'], deadlineAt: '2099-01-01T15:00Z' })).status, 400);
});

test('PUT replaces only my slots, is idempotent and preserves previous data on invalid input', async t => {
  const { leader, member, put, read } = await fixture(t);
  await put(leader, [a]);
  await put(member, [b, c]);
  for (let i = 0; i < 2; i++) {
    assert.equal((await put(member, [d, c, c], { userId: leader.id })).status, 204);
    assert.deepEqual((await read(member)).mySlots, [c, d]);
  }
  for (const invalid of ['2099-01-01T00:15Z', '2099-01-01T02:00Z', '2099-01-03T00:00Z', 'bad']) {
    assert.equal((await put(member, [a, invalid])).status, 400);
  }
  assert.deepEqual((await read(member)).mySlots, [c, d]);
  assert.equal((await put(member, [])).status, 204);
  assert.deepEqual((await read(member)).mySlots, []);
  assert.deepEqual((await read()).mySlots, [a]);
});

test('team membership, leader role and request origin are enforced', async t => {
  const { request, path, member, outsider, otherTeam, id, put, post } = await fixture(t);
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, { cookie: outsider.cookie })).status, 403);
  assert.equal((await put(outsider, [a])).status, 403);
  assert.equal((await request(`/teams/${otherTeam.id}/meetings/${id}/time`, { cookie: outsider.cookie })).status, 404);
  assert.equal((await request(`${path}/availability`, {
    method: 'PUT', cookie: member.cookie, data: { slots: [a] }, fetchSite: 'cross-site',
  })).status, 403);
  for (const action of ['close', 'confirm', 'cancel']) {
    assert.equal((await post(action, a, member)).status, 403);
  }
});

test('cross-origin POST requests cannot close, cancel or confirm a meeting', async t => {
  const { request, path, leader, put, post, read } = await fixture(t);
  await put(leader, [a, b]);
  for (const action of ['close', 'cancel', 'confirm']) {
    if (action === 'confirm') await post('close');
    const before = await read();
    for (const fetchSite of ['cross-site', 'same-site']) {
      const response = await request(`${path}/${action}`, {
        cookie: leader.cookie, method: 'POST', fetchSite, data: action === 'confirm' ? { startAt: a } : undefined,
      });
      assert.equal(response.status, 403);
      assert.equal(response.body.code, 'CROSS_ORIGIN_REQUEST');
    }
    assert.deepEqual(await read(), before);
  }
});

test('cross-origin PUT is rejected before checking state or parsing the body', async t => {
  const { request, path, member, post } = await fixture(t);
  await post('close');
  for (const slots of [[a], Array(1500).fill(a)]) {
    const response = await request(`${path}/availability`, {
      method: 'PUT', cookie: member.cookie, fetchSite: 'cross-site', data: { slots },
    });
    assert.equal(response.status, 403);
    assert.equal(response.body.code, 'CROSS_ORIGIN_REQUEST');
  }
});

test('malformed slots and confirmation timestamps return 400 without changing data', async t => {
  const { member, put, post, read } = await fixture(t);
  await put(member, [a, b]);
  assert.equal((await put(member, a)).status, 400);
  assert.deepEqual((await read(member)).mySlots, [a, b]);
  await post('close');
  assert.equal((await post('confirm', 'bad')).status, 400);
  assert.equal((await read()).state, 'CLOSED');
});

test('elapsed deadline closes responses and permits confirmation without a manual close', async t => {
  const { db, id, leader, read, put, post } = await fixture(t);
  await put(leader, [a, b]);
  db.prepare("UPDATE meetings SET deadline_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(id);
  assert.equal((await read()).state, 'CLOSED');
  assert.equal((await put(leader, [])).status, 409);
  assert.equal((await post('close')).status, 409);
  assert.equal((await post('confirm', a)).status, 204);
  assert.equal((await read()).state, 'CONFIRMED');
});

test('a meeting without a deadline takes answers until the leader closes it', async t => {
  const { db, request, team, id, leader, member, create, read, put, post } = await fixture(t, { deadlineAt: null });
  assert.equal((await read()).deadlineAt, null);
  assert.equal((await create({ deadlineAt: null })).body.code, 'DUPLICATE_MEETING');
  const summary = async () => (await request(`/teams/${team.id}`, { cookie: leader.cookie })).body.meetings.find(item => item.id === id);
  assert.deepEqual([(await summary()).state, (await summary()).deadlineAt], ['RECRUITING', null]);
  assert.equal((await put(member, [a, b])).status, 204);
  assert.equal((await post('close')).status, 204);
  assert.equal((await put(member, [])).status, 409);
  assert.equal((await post('confirm', a)).status, 204);
  assert.equal(db.prepare('SELECT deadline_at FROM meetings WHERE id = ?').get(id).deadline_at, null);
});

test('only the chosen participants answer, count and propose menus', async t => {
  const { request, team, leader, member, outsider, create } = await fixture(t);
  // Not in the team yet.
  assert.equal((await create({ participantIds: [member.id, outsider.id] })).status, 400);
  const joined = await request('/teams/join', { cookie: outsider.cookie, data: { inviteCode: team.inviteCode } });
  assert.equal(joined.status, 201);
  for (const participantIds of [[], null, 'all', [member.id, member.id], [member.id, 999], [String(member.id)]]) {
    assert.equal((await create({ participantIds })).status, 400, JSON.stringify(participantIds));
  }
  const participantIds = [outsider.id, member.id];
  const created = await create({ participantIds });
  assert.equal(created.status, 201);
  assert.equal((await create({ participantIds: participantIds.toReversed() })).body.code, 'DUPLICATE_MEETING');
  assert.equal((await create({ participantIds: [member.id] })).status, 201);

  const { id } = created.body.meeting;
  const path = `/teams/${team.id}/meetings/${id}`;
  const put = account => request(`${path}/time/availability`, { method: 'PUT', cookie: account.cookie, data: { slots: [a, b] } });
  const post = (action, data = {}, account = leader) => request(`${path}/${action}`, { cookie: account.cookie, data });
  const refused = await put(leader);
  assert.deepEqual([refused.status, refused.body.code], [403, 'TIME_PARTICIPANT_REQUIRED']);
  for (const account of [member, outsider]) assert.equal((await put(account)).status, 204);

  const { time } = (await request(`${path}/time`, { cookie: leader.cookie })).body;
  assert.deepEqual([time.headcount, time.responseCount, time.canRespond], [2, 2, false]);
  assert.deepEqual(time.members.map(user => user.id).sort(), [member.id, outsider.id].sort());
  const { meetings } = (await request(`/teams/${team.id}`, { cookie: leader.cookie })).body;
  const summary = meetings.find(item => item.id === id);
  assert.deepEqual([summary.memberCount, summary.responseCount, summary.participating], [2, 2, false]);
  const detail = (await request(path, { cookie: member.cookie })).body;
  assert.deepEqual(detail.members.map(user => user.id).sort(), [member.id, outsider.id].sort());

  for (const [action, data] of [['meal/candidates', { name: '국밥' }], ['meal/skip', {}]]) {
    const rejected = await post(action, data);
    assert.deepEqual([rejected.status, rejected.body.code], [403, 'MEAL_ATTENDEE_REQUIRED']);
  }
  assert.equal((await request(`${path}/meal`, { cookie: leader.cookie })).body.meal.canPropose, false);
  assert.equal((await post('meal/candidates', { name: '국밥' }, member)).status, 201);
  // The leader still runs the meeting.
  assert.equal((await post('time/close')).status, 204);
  assert.equal((await post('time/confirm', { startAt: a })).status, 204);
  assert.equal((await post('meal/close')).status, 204);
  assert.equal((await post('meal/open-voting')).status, 204);
  const candidateId = (await request(`${path}/meal`, { cookie: member.cookie })).body.meal.candidates[0].id;
  assert.equal((await post('meal/votes', { candidateId })).body.code, 'MEAL_PARTICIPANT_REQUIRED');
  assert.equal((await post('meal/votes', { candidateId }, member)).status, 204);
});

test('members who join later belong to a meeting for the whole team only', async t => {
  const { request, team, leader, member, outsider, id, create } = await fixture(t);
  const some = (await create({ title: 'Some', participantIds: [leader.id, member.id] })).body.meeting.id;
  await request('/teams/join', { cookie: outsider.cookie, data: { inviteCode: team.inviteCode } });
  for (const [meetingId, headcount, canRespond] of [[id, 3, true], [some, 2, false]]) {
    const { time } = (await request(`/teams/${team.id}/meetings/${meetingId}/time`, { cookie: outsider.cookie })).body;
    assert.deepEqual([time.headcount, time.canRespond], [headcount, canRespond]);
  }
});

test('a time that has begun is neither ranked nor confirmed', async t => {
  const { db, id, leader, member, read, put, post } = await fixture(t, {
    dateMode: 'PICK', dates: ['2099-01-01', '2099-01-02'],
  });
  const later = ['2099-01-02T00:00:00.000Z', '2099-01-02T00:30:00.000Z'];
  await put(member, [a, b]);
  await put(leader, [a, b, ...later]);
  await post('close');
  assert.equal((await read()).priorities[0].startAt, a);
  db.prepare("UPDATE meeting_dates SET meeting_date = '2020-01-01' WHERE meeting_id = ? AND meeting_date = '2099-01-01'").run(id);
  db.prepare("UPDATE meetings SET date_start = '2020-01-01' WHERE id = ?").run(id);
  db.prepare("UPDATE availability SET slot_start = replace(slot_start, '2099-01-01', '2020-01-01') WHERE meeting_id = ?").run(id);
  assert.deepEqual((await read()).priorities.map(item => [item.startAt, item.count, item.rank]), [[later[0], 1, 1]]);
  assert.equal((await post('confirm', a.replace('2099', '2020'))).status, 409);
  assert.equal((await post('confirm', later[0])).status, 204);
  assert.deepEqual((await read()).result.userIds, [leader.id]);
});

test('a time for two people can be confirmed even when another time suits more', async t => {
  const { request, team, leader, member, outsider, read, put, post } = await fixture(t);
  const joined = await request('/teams/join', { cookie: outsider.cookie, data: { inviteCode: team.inviteCode } });
  assert.equal(joined.status, 201);
  await put(leader, [a, b, c, d]);
  await put(member, [a, b, c, d]);
  await put(outsider, [a, b]);
  await post('close');
  assert.deepEqual((await read()).priorities.map(item => [item.startAt, item.count]), [[a, 3], [b, 2], [c, 2]]);
  assert.equal((await post('confirm', c)).status, 204);
  const { result } = await read();
  assert.equal(result.startAt, c);
  assert.deepEqual(new Set(result.userIds), new Set([leader.id, member.id]));
});

test('zero participants cannot be confirmed and cancellation is terminal', async t => {
  const { member, read, put, post } = await fixture(t);
  await put(member, [a, c]);
  await post('close');
  assert.equal((await post('confirm', a)).status, 409);
  assert.equal((await post('cancel')).status, 204);
  const canceled = await read(member);
  assert.equal(canceled.state, 'CANCELED');
  assert.ok(Date.parse(canceled.canceledAt));
  assert.deepEqual(canceled.mySlots, [a, c]);
  assert.equal((await put(member, [])).status, 409);
  for (const action of ['close', 'confirm', 'cancel']) assert.equal((await post(action, a)).status, 409);
});

test('leader can cancel during recruitment', async t => {
  const { post, read } = await fixture(t);
  assert.equal((await post('cancel')).status, 204);
  assert.equal((await read()).state, 'CANCELED');
});

test('the 14 days of an older meeting fit a PUT and tied maxima beyond the top five remain eligible', async t => {
  const { db, id, member, put, read, post } = await fixture(t, { dayStartMin: 0, dayEndMin: 1440 });
  db.prepare("UPDATE meetings SET date_end = '2099-01-14' WHERE id = ?").run(id);
  const slots = (await read()).slots.map(slot => slot.startAt);
  assert.equal(slots.length, 672);
  assert.equal((await put(member, slots)).status, 204);
  const { priorities } = await read();
  assert.deepEqual(priorities.map(item => item.rank), [1, 1, 1, 1, 1]);
  await post('close');
  assert.equal((await post('confirm', slots[47])).status, 409);
  assert.equal((await post('confirm', slots.at(-2))).status, 204);
  assert.deepEqual((await read()).result.userIds, [member.id]);
});

test('concurrent confirmations on separate connections produce one persistent result', async t => {
  const temp = createTempDbDirectory();
  const { db, id, path, leader, put, post, read } = await fixture(t, {}, temp.path);
  const second = await startFileApp(t, temp.path);
  t.after(temp.cleanup);
  await put(leader, [a, b, c]);
  await post('close');
  const responses = await Promise.all([
    post('confirm', a),
    second.request(`${path}/confirm`, { cookie: leader.cookie, data: { startAt: b } }),
  ]);
  assert.deepEqual(responses.map(r => r.status).sort(), [204, 409]);
  const rows = db.prepare('SELECT start_at FROM time_results WHERE meeting_id = ?').all(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].start_at, responses[0].status === 204 ? a : b);
  assert.equal((await read()).result.startAt, rows[0].start_at);
});

test('an insert failure rolls back the confirmed state', async t => {
  const { db, member, read, put, post } = await fixture(t);
  const log = t.mock.method(console, 'error', () => {});
  await put(member, [a, b]);
  await post('close');
  db.exec(`CREATE TRIGGER fail_result BEFORE INSERT ON time_results BEGIN
    SELECT RAISE(ABORT, 'result failure');
  END`);
  assert.equal((await post('confirm', a)).status, 500);
  assert.match(log.mock.calls[0].arguments[0].message, /result failure/);
  const time = await read();
  assert.equal(time.state, 'CLOSED');
  assert.equal(time.result, null);
  db.exec('DROP TRIGGER fail_result');
  assert.equal((await post('confirm', a)).status, 204);
});

test('a timeless meeting compares dates only, from answers to the meal', async t => {
  const times = { dayStartMin: undefined, dayEndMin: undefined, durationMin: undefined };
  const { db, request, team, id, leader, member, create, read, put, post } = await fixture(t, { ...times, timeless: true });
  const [first, second] = ['2098-12-31T15:00:00.000Z', '2099-01-01T15:00:00.000Z'];
  const time = await read();
  assert.equal(time.timeless, true);
  assert.deepEqual(time.slots.map(slot => slot.startAt), [first, second]);
  assert.equal((await put(leader, [a])).status, 400);
  assert.equal((await put(leader, [first, second])).status, 204);
  assert.equal((await put(member, [second])).status, 204);
  assert.deepEqual((await read()).priorities.map(item => [item.startAt, item.count]), [[second, 2], [first, 1]]);
  await post('close');
  assert.equal((await post('confirm', first)).status, 409);
  assert.equal((await post('confirm', second)).status, 204);
  const path = `/teams/${team.id}/meetings/${id}`;
  const { meeting } = (await request(path, { cookie: member.cookie })).body;
  assert.equal(meeting.timeless, true);
  assert.equal(meeting.confirmedStartAt, second);
  const proposed = await request(`${path}/meal/candidates`, { cookie: member.cookie, data: { name: '국밥' } });
  assert.equal(proposed.status, 201);

  const count = () => db.prepare('SELECT COUNT(*) AS n FROM meetings').get().n;
  const before = count();
  assert.equal((await create({ timeless: 'yes' })).status, 400);
  assert.equal((await create({ timeless: true })).body.code, 'DUPLICATE_MEETING');
  assert.equal((await create({ timeless: true, deadlineAt: undefined })).status, 400);
  assert.equal(count(), before);
  assert.equal((await create({ timeless: false })).status, 201);
});
