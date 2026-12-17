import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meetingFixture } from './helpers.js';

const schedule = {
  title: 'Weekly', kind: 'TEAM_MEETING', dateMode: 'RANGE', dateStart: '2099-01-01', dateEnd: '2099-01-02',
  dayStartMin: 540, dayEndMin: 660, durationMin: 60, deadlineAt: '2098-12-31T18:00:00+09:00',
};
const slots = ['2099-01-01T00:00:00.000Z', '2099-01-01T00:30:00.000Z'];

async function fixture(t, creator = 'leader') {
  const context = await meetingFixture(t);
  const { request, team } = context;
  const created = await request(`/teams/${team.id}/meetings`, { cookie: context[creator].cookie, data: schedule });
  assert.equal(created.status, 201);
  const path = `/teams/${team.id}/meetings/${created.body.meeting.id}`;
  const edit = (data, account = context.leader) => request(path, { method: 'PATCH', cookie: account.cookie, data });
  const read = async () => (await request(path, { cookie: context.leader.cookie })).body.meeting;
  return { ...context, id: created.body.meeting.id, path, edit, read };
}

test('an edit changes the title, kind and deadline and keeps the answers', async t => {
  const { request, leader, path, edit, read } = await fixture(t);
  await request(`${path}/time/availability`, { method: 'PUT', cookie: leader.cookie, data: { slots } });
  assert.equal((await edit({ title: '  New name ', kind: 'CASUAL', deadlineAt: '2098-12-30T12:00:00+09:00' })).status, 204);
  let meeting = await read();
  assert.equal(meeting.title, 'New name');
  assert.equal(meeting.kind, 'CASUAL');
  assert.equal(meeting.deadlineAt, '2098-12-30T03:00:00.000Z');
  assert.equal(meeting.dateStart, '2099-01-01');
  const { time } = (await request(`${path}/time`, { cookie: leader.cookie })).body;
  assert.deepEqual(time.mySlots, slots);

  assert.equal((await edit({ title: 'Only title' })).status, 204);
  meeting = await read();
  assert.equal(meeting.kind, 'CASUAL');
  assert.equal(meeting.deadlineAt, '2098-12-30T03:00:00.000Z');

  assert.equal((await edit({ title: 'Open end', kind: null, deadlineAt: null })).status, 204);
  meeting = await read();
  assert.equal(meeting.kind, null);
  assert.equal(meeting.deadlineAt, null);
});

test('only the leader and the creator edit a meeting', async t => {
  const own = await fixture(t, 'member');
  assert.equal((await own.edit({ title: 'By creator' }, own.member)).status, 204);
  assert.equal((await own.edit({ title: 'By leader' })).status, 204);
  assert.equal((await own.edit({ title: 'No' }, own.outsider)).status, 403);
  const other = await fixture(t);
  assert.equal((await other.edit({ title: 'No' }, other.member)).status, 403);
  assert.equal((await other.read()).title, 'Weekly');
});

test('wrong values change nothing', async t => {
  const { edit, read } = await fixture(t);
  const before = await read();
  for (const changes of [{ title: ' ' }, { title: 'a'.repeat(25) }, { title: undefined }, { kind: 'PARTY' },
    { deadlineAt: '2020-01-01T00:00:00+09:00' }, { deadlineAt: '2099-01-03T00:00:00+09:00' }, { deadlineAt: 'soon' }]) {
    const response = await edit({ title: 'Changed', ...changes });
    assert.equal(response.status, 400, JSON.stringify(changes));
  }
  // A wrong kind also takes back the deadline sent with it.
  assert.equal((await edit({ title: 'Changed', kind: 'PARTY', deadlineAt: '2098-12-30T12:00:00+09:00' })).status, 400);
  assert.deepEqual(await read(), before);
});

test('the deadline is fixed once responses close, and a canceled meeting is read-only', async t => {
  const { request, db, leader, id, path, edit, read } = await fixture(t);
  const deadlineAt = '2098-12-30T12:00:00+09:00';
  // A passed deadline closes the responses too.
  db.prepare("UPDATE meetings SET deadline_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
  assert.equal((await edit({ title: 'Late', deadlineAt })).status, 409);
  db.prepare('UPDATE meetings SET deadline_at = NULL WHERE id = ?').run(id);
  assert.equal((await request(`${path}/time/close`, { method: 'POST', cookie: leader.cookie })).status, 204);
  assert.equal((await edit({ title: 'Late', deadlineAt })).status, 409);
  assert.equal((await read()).title, 'Weekly');
  assert.equal((await edit({ title: 'Closed', kind: 'OTHER' })).status, 204);
  assert.equal((await request(`${path}/time/cancel`, { method: 'POST', cookie: leader.cookie })).status, 204);
  assert.equal((await edit({ title: 'Canceled' })).status, 409);
  assert.equal((await read()).title, 'Closed');
});

test('a confirmed meeting keeps its time, and only its title and kind change', async t => {
  const { request, leader, path, edit, read } = await fixture(t);
  await request(`${path}/time/availability`, { method: 'PUT', cookie: leader.cookie, data: { slots } });
  for (const [action, data] of [['close'], ['confirm', { startAt: slots[0] }]]) {
    assert.equal((await request(`${path}/time/${action}`, { method: 'POST', cookie: leader.cookie, data })).status, 204);
  }
  assert.equal((await edit({ title: 'Late', deadlineAt: null })).status, 409);
  assert.equal((await edit({ title: 'Confirmed', kind: 'CASUAL' })).status, 204);
  const meeting = await read();
  assert.equal(meeting.state, 'CONFIRMED');
  assert.equal(meeting.title, 'Confirmed');
  assert.equal(meeting.kind, 'CASUAL');
});
