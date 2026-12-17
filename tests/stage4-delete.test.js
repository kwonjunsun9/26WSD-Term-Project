import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meetingFixture } from './helpers.js';

const childTables = [
  'meal_votes', 'meal_results', 'meal_candidates', 'meal_skips', 'meal_decisions',
  'availability', 'time_responses', 'time_results', 'meeting_dates', 'meeting_participants',
];

async function fixture(t) {
  const context = await meetingFixture(t, ':memory:');
  const { db, leader, member, team } = context;
  const start = '2030-01-02T01:00:00.000Z';

  function setState(id, state) {
    db.prepare('UPDATE meetings SET state = ? WHERE id = ?').run(state, id);
  }

  // Put at least one row in every table that refers to the meeting.
  function fill(id) {
    for (const user of [leader, member]) {
      db.prepare('INSERT INTO availability (team_id, meeting_id, user_id, slot_start) VALUES (?, ?, ?, ?)')
        .run(team.id, id, user.id, start);
      db.prepare('INSERT INTO time_responses (team_id, meeting_id, user_id) VALUES (?, ?, ?)')
        .run(team.id, id, user.id);
    }
    db.prepare('INSERT INTO time_results (team_id, meeting_id, start_at, finalized_by) VALUES (?, ?, ?, ?)')
      .run(team.id, id, start, leader.id);
    db.prepare('INSERT INTO meeting_dates (meeting_id, meeting_date) VALUES (?, ?)').run(id, '2030-01-02');
    db.prepare('INSERT INTO meeting_participants (team_id, meeting_id, user_id) VALUES (?, ?, ?), (?, ?, ?)')
      .run(team.id, id, leader.id, team.id, id, member.id);
    const candidate = db.prepare(`
      INSERT INTO meal_candidates (meeting_id, submitted_by, name) VALUES (?, ?, '비빔밥') RETURNING id
    `).get(id, member.id);
    db.prepare('INSERT INTO meal_skips (meeting_id, user_id) VALUES (?, ?)').run(id, leader.id);
    db.prepare('INSERT INTO meal_votes (meeting_id, user_id, candidate_id) VALUES (?, ?, ?)')
      .run(id, member.id, candidate.id);
    db.prepare("INSERT INTO meal_results (meeting_id, candidate_id, finalized_by, method) VALUES (?, ?, ?, 'VOTE')")
      .run(id, candidate.id, leader.id);
  }

  const rows = id => Object.fromEntries(childTables.map(table =>
    [table, db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE meeting_id = ?`).get(id).n]));
  const remove = (meeting, user) => context.request(meeting.path, { method: 'DELETE', cookie: user?.cookie });
  return { ...context, start, setState, fill, rows, remove };
}

test('leader deletes confirmed and canceled meetings with every child row', async (t) => {
  const { db, request, leader, meeting, createMeeting, setState, fill, rows, remove } = await fixture(t);
  const kept = await createMeeting();
  fill(kept.id);
  const keptRows = rows(kept.id);
  assert.ok(Object.values(keptRows).every(count => count > 0));

  for (const [target, state] of [[meeting, 'CONFIRMED'], [await createMeeting(), 'CANCELED']]) {
    fill(target.id);
    setState(target.id, state);
    assert.equal((await remove(target, leader)).status, 204, state);
    assert.ok(Object.values(rows(target.id)).every(count => count === 0), state);
    assert.equal((await request(target.path, { cookie: leader.cookie })).status, 404);
    assert.equal((await remove(target, leader)).status, 404);
  }
  assert.deepEqual(rows(kept.id), keptRows);
  assert.equal((await request(kept.path, { cookie: leader.cookie })).status, 200);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('recruiting and closed meetings cannot be deleted', async (t) => {
  const { db, leader, meeting, setState, remove } = await fixture(t);
  for (const state of ['RECRUITING', 'CLOSED']) {
    setState(meeting.id, state);
    const result = await remove(meeting, leader);
    assert.equal(result.status, 409, state);
    assert.equal(result.body.code, 'MEETING_STATE_CONFLICT');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM meetings').get().n, 1);
});

test('a member cannot delete a meeting of someone else', async (t) => {
  const { db, request, leader, member, outsider, otherTeam, meeting, setState, remove } = await fixture(t);
  setState(meeting.id, 'CONFIRMED');
  const byMember = await remove(meeting, member);
  assert.equal(byMember.status, 403);
  assert.equal(byMember.body.code, 'MEETING_MANAGER_REQUIRED');
  const byOutsider = await remove(meeting, outsider);
  assert.equal(byOutsider.status, 403);
  assert.equal(byOutsider.body.code, 'TEAM_FORBIDDEN');
  assert.equal((await remove(meeting)).status, 401);
  const viaOtherTeam = `/teams/${otherTeam.id}/meetings/${meeting.id}`;
  assert.equal((await request(viaOtherTeam, { method: 'DELETE', cookie: outsider.cookie })).status, 404);
  const crossSite = await request(meeting.path, { method: 'DELETE', cookie: leader.cookie, fetchSite: 'cross-site' });
  assert.equal(crossSite.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM meetings').get().n, 1);
});

test('a failed delete keeps the meeting and all child rows', async (t) => {
  const { db, request, leader, meeting, setState, fill, rows, remove } = await fixture(t);
  const log = t.mock.method(console, 'error', () => {});
  fill(meeting.id);
  setState(meeting.id, 'CONFIRMED');
  const before = rows(meeting.id);
  db.exec(`
    CREATE TRIGGER fail_delete BEFORE DELETE ON meetings
    BEGIN SELECT RAISE(ABORT, 'forced meeting delete failure'); END
  `);
  assert.equal((await remove(meeting, leader)).status, 500);
  assert.match(log.mock.calls[0].arguments[0].message, /forced meeting delete failure/);
  assert.deepEqual(rows(meeting.id), before);
  assert.equal((await request(meeting.path, { cookie: leader.cookie })).status, 200);
});

test('summaries report responses, the confirmed time and members', async (t) => {
  const { db, request, leader, member, team, meeting, start, fill, setState } = await fixture(t);
  const read = async (user) => {
    const list = await request(`/teams/${team.id}`, { cookie: user.cookie });
    const detail = await request(meeting.path, { cookie: user.cookie });
    assert.equal(list.status, 200);
    assert.equal(detail.status, 200);
    return { list: list.body, detail: detail.body };
  };
  const members = [
    { id: leader.id, displayName: leader.displayName, role: 'LEADER' },
    { id: member.id, displayName: member.displayName, role: 'MEMBER' },
  ];

  const empty = await read(member);
  assert.equal(empty.list.team.memberCount, 2);
  assert.deepEqual(empty.list.members, members);
  assert.deepEqual(empty.detail.members, members);
  assert.equal(empty.detail.role, 'MEMBER');
  assert.deepEqual(Object.keys(empty.list.meetings[0]).sort(), [
    'canceledAt', 'confirmedStartAt', 'createdAt', 'dateEnd', 'dateMode', 'dateStart', 'dates', 'dayEndMin', 'dayStartMin',
    'deadlineAt', 'description', 'durationMin', 'id', 'kind', 'memberCount', 'myResponded', 'participating', 'responseCount',
    'state', 'timeless', 'title',
  ]);
  for (const summary of [empty.list.meetings[0], empty.detail.meeting]) {
    assert.partialDeepStrictEqual(summary, {
      id: meeting.id, state: 'RECRUITING', dateMode: 'RANGE', durationMin: 60,
      responseCount: 0, memberCount: 2, myResponded: false, confirmedStartAt: null,
    });
  }
  assert.equal(empty.detail.meeting.dates, null);

  fill(meeting.id);
  for (const table of ['availability', 'time_responses']) {
    db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(leader.id);
  }
  // A second slot of the same member must not count as another response.
  db.prepare('INSERT INTO availability (team_id, meeting_id, user_id, slot_start) VALUES (?, ?, ?, ?)')
    .run(team.id, meeting.id, member.id, '2030-01-02T01:30:00.000Z');
  db.prepare("UPDATE meetings SET date_mode = 'PICK' WHERE id = ?").run(meeting.id);
  setState(meeting.id, 'CONFIRMED');
  for (const [user, myResponded] of [[leader, false], [member, true]]) {
    const { list, detail } = await read(user);
    for (const summary of [list.meetings[0], detail.meeting]) {
      assert.partialDeepStrictEqual(summary, {
        state: 'CONFIRMED', responseCount: 1, myResponded, confirmedStartAt: start,
      });
    }
    assert.deepEqual(detail.meeting.dates, ['2030-01-02']);
  }
});

test('a passed deadline turns only a recruiting meeting into a closed one', async (t) => {
  const { db, request, leader, team, meeting, setState, remove } = await fixture(t);
  db.prepare('UPDATE meetings SET deadline_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', meeting.id);
  for (const [state, expected] of [['RECRUITING', 'CLOSED'], ['CONFIRMED', 'CONFIRMED'], ['CANCELED', 'CANCELED']]) {
    setState(meeting.id, state);
    const list = await request(`/teams/${team.id}`, { cookie: leader.cookie });
    const detail = await request(meeting.path, { cookie: leader.cookie });
    assert.equal(list.body.meetings[0].state, expected);
    assert.equal(detail.body.meeting.state, expected);
    if (state === 'RECRUITING') assert.equal((await remove(meeting, leader)).status, 409);
  }
});

test('the leader renames the team; members and outsiders cannot', async (t) => {
  const { request, leader, member, outsider, team } = await fixture(t);
  const path = `/teams/${team.id}`;
  const rename = (user, name) => request(path, { method: 'PATCH', cookie: user?.cookie, data: { name } });
  assert.equal((await rename(undefined, '새 이름')).status, 401);
  assert.equal((await rename(member, '새 이름')).body.code, 'LEADER_REQUIRED');
  assert.equal((await rename(outsider, '새 이름')).body.code, 'TEAM_FORBIDDEN');
  for (const name of [undefined, '  ', 'x'.repeat(81)]) assert.equal((await rename(leader, name)).status, 400);
  assert.equal((await request(path, { cookie: member.cookie })).body.team.name, team.name);
  assert.equal((await rename(leader, '  새 이름 ')).status, 204);
  assert.equal((await request(path, { cookie: member.cookie })).body.team.name, '새 이름');
});

test('only the leader deletes the team, with everything in it and nothing else', async (t) => {
  const { db, request, leader, member, outsider, team, otherTeam, meeting, createMeeting, setState, fill, rows } = await fixture(t);
  const path = `/teams/${team.id}`;
  const recruiting = await createMeeting();
  const kept = await createMeeting(outsider, otherTeam.id);
  for (const { id } of [meeting, recruiting]) fill(id);
  setState(meeting.id, 'CONFIRMED');
  for (const [target, user] of [[path, leader], [`/teams/${otherTeam.id}`, outsider]]) {
    const { body } = await request(`${target}/posts`, { cookie: user.cookie, data: { title: 't', body: 'b' } });
    const comment = await request(`${target}/posts/${body.post.id}/comments`, { cookie: user.cookie, data: { body: 'c' } });
    assert.equal(comment.status, 201);
  }
  const remove = (user) => request(path, { method: 'DELETE', cookie: user?.cookie });
  assert.equal((await remove()).status, 401);
  assert.equal((await remove(member)).body.code, 'LEADER_REQUIRED');
  assert.equal((await remove(outsider)).body.code, 'TEAM_FORBIDDEN');

  const log = t.mock.method(console, 'error', () => {});
  db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON teams BEGIN SELECT RAISE(ABORT, 'forced team delete failure'); END");
  assert.equal((await remove(leader)).status, 500);
  assert.match(log.mock.calls[0].arguments[0].message, /forced team delete failure/);
  assert.ok(Object.values(rows(meeting.id)).every(count => count > 0));
  db.exec('DROP TRIGGER fail_delete');

  assert.equal((await remove(leader)).status, 204);
  assert.equal((await request(path, { cookie: leader.cookie })).status, 404);
  assert.deepEqual((await request('/teams', { cookie: member.cookie })).body.teams, []);
  for (const { id } of [meeting, recruiting]) assert.ok(Object.values(rows(id)).every(count => count === 0));
  assert.equal((await request(kept.path, { cookie: outsider.cookie })).status, 200);
  for (const table of ['teams', 'meetings', 'posts', 'comments', 'team_members']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 1, table);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 3);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
