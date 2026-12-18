import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meetingFixture } from './helpers.js';

const start = '2030-01-02T01:00:00.000Z';

async function fixture(t) {
  const context = await meetingFixture(t, ':memory:');
  const { db, request, leader, member, team } = context;
  const teamPath = `/teams/${team.id}`;
  const as = (user, path, options = {}) => request(path, { cookie: user.cookie, ...options });
  const remove = (user, target = member) => as(user, `${teamPath}/members/${target.id}`, { method: 'DELETE' });
  const readTeam = async () => (await as(leader, teamPath)).body;

  // A one-hour meeting on 2030-01-02 from 10:00 to 12:00 in Korea.
  async function create(user, extra = {}) {
    const response = await as(user, `${teamPath}/meetings`, {
      data: {
        title: `회의 ${Math.random()}`.slice(0, 16), dateMode: 'RANGE', dateStart: '2030-01-02', dateEnd: '2030-01-02',
        dayStartMin: 600, dayEndMin: 720, durationMin: 60, deadlineAt: null, ...extra,
      },
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return { id: response.body.meeting.id, path: `${teamPath}/meetings/${response.body.meeting.id}` };
  }
  const answer = async (user, meeting) => assert.equal((await as(user, `${meeting.path}/time/availability`, {
    method: 'PUT', data: { slots: [start, '2030-01-02T01:30:00.000Z'] },
  })).status, 204);
  const post = async (user, path, data = {}) => {
    const response = await as(user, path, { data });
    assert.ok(response.status < 300, `${path} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const confirm = async (meeting) => {
    await post(leader, `${meeting.path}/time/close`);
    await post(leader, `${meeting.path}/time/confirm`, { startAt: start });
  };
  const time = async (meeting) => (await as(leader, `${meeting.path}/time`)).body.time;
  const meal = async (meeting) => (await as(leader, `${meeting.path}/meal`)).body.meal;
  return { ...context, db, teamPath, as, remove, readTeam, create, answer, post, confirm, time, meal };
}

test('only the leader removes members, and never the leader', async (t) => {
  const { remove, leader, member, outsider } = await fixture(t);
  const refused = async (user, target, status, code) => {
    const response = await remove(user, target);
    assert.deepEqual([response.status, response.body.code], [status, code]);
  };
  await refused({}, member, 401, 'AUTH_REQUIRED');
  await refused(member, leader, 403, 'LEADER_REQUIRED');
  await refused(outsider, member, 403, 'TEAM_FORBIDDEN');
  await refused(leader, leader, 409, 'LEADER_NOT_REMOVABLE');
  await refused(leader, outsider, 404, 'MEMBER_NOT_FOUND');
  assert.equal((await remove(leader)).status, 204);
  await refused(leader, member, 404, 'MEMBER_NOT_FOUND');
});

test('a removed member loses access and only returns with the new code', async (t) => {
  const { as, remove, readTeam, create, answer, leader, member, team, teamPath } = await fixture(t);
  const meeting = await create(member);
  await answer(member, meeting);
  await remove(leader);

  for (const path of [teamPath, meeting.path, `${meeting.path}/time`, `${meeting.path}/meal`, `${teamPath}/posts`]) {
    assert.equal((await as(member, path)).status, 403, path);
  }
  // Also for the meeting that this member created.
  assert.equal((await as(member, `${meeting.path}/time/close`, { method: 'POST', data: {} })).status, 403);
  assert.equal((await as(member, `${meeting.path}/time/availability`, { method: 'PUT', data: { slots: [] } })).status, 403);
  assert.deepEqual((await as(member, '/teams')).body.teams, []);
  const after = await readTeam();
  assert.equal(after.team.memberCount, 1);
  assert.deepEqual(after.members.map(({ id }) => id), [leader.id]);
  assert.notEqual(after.team.inviteCode, team.inviteCode);

  const join = (inviteCode) => as(member, '/teams/join', { data: { inviteCode } });
  assert.equal((await join(team.inviteCode)).status, 404);
  const joined = await join(after.team.inviteCode);
  assert.equal(joined.status, 201);
  assert.equal(joined.body.team.role, 'MEMBER');
  assert.equal((await join(after.team.inviteCode)).body.code, 'ALREADY_JOINED');
  assert.equal((await as(member, meeting.path)).body.canManage, true);
  assert.equal((await readTeam()).team.memberCount, 2);
});

test('answers of a removed member no longer count, and the leader manages the meeting', async (t) => {
  const { remove, readTeam, create, answer, confirm, time, leader, member } = await fixture(t);
  const meeting = await create(member);
  await answer(leader, meeting);
  await answer(member, meeting);
  assert.equal((await time(meeting)).responseCount, 2);
  await remove(leader);

  const open = await time(meeting);
  assert.deepEqual([open.headcount, open.responseCount, open.priorities[0].userIds], [1, 1, [leader.id]]);
  const row = (await readTeam()).meetings.find(({ id }) => id === meeting.id);
  assert.deepEqual([row.memberCount, row.responseCount], [1, 1]);
  await confirm(meeting);
  assert.deepEqual((await time(meeting)).result.userIds, [leader.id]);
});

test('a meeting chosen only for the removed member stays readable and does not become a team meeting', async (t) => {
  const { as, remove, create, answer, confirm, time, leader, member } = await fixture(t);
  const meeting = await create(leader, { participantIds: [member.id] });
  await answer(member, meeting);
  await confirm(meeting);
  await remove(leader);
  const read = await time(meeting);
  assert.deepEqual([read.headcount, read.responseCount, read.canRespond], [0, 0, false]);
  assert.deepEqual([read.result.startAt, read.result.userIds], [start, []]);
  assert.deepEqual((await as(leader, meeting.path)).body.members, []);
});

test('after joining again, answers to open meetings are gone and those to confirmed ones are back', async (t) => {
  const { as, remove, readTeam, create, answer, confirm, time, leader, member } = await fixture(t);
  const [open, closed, confirmed] = [await create(leader), await create(leader), await create(leader)];
  for (const meeting of [open, closed, confirmed]) await answer(member, meeting);
  assert.equal((await as(leader, `${closed.path}/time/close`, { method: 'POST', data: {} })).status, 204);
  await confirm(confirmed);
  await remove(leader);
  const { inviteCode } = (await readTeam()).team;
  assert.equal((await as(member, '/teams/join', { data: { inviteCode } })).status, 201);

  for (const meeting of [open, closed]) {
    const read = await time(meeting);
    assert.deepEqual([read.headcount, read.responseCount, read.priorities], [2, 0, []]);
  }
  assert.deepEqual((await time(confirmed)).result.userIds, [member.id]);
});

test('menus go while collecting, votes go while voting, and a decided menu stays', async (t) => {
  const { remove, create, post, meal, leader, member } = await fixture(t);
  const [collecting, voting, decided] = [await create(leader), await create(leader), await create(leader)];
  for (const meeting of [collecting, voting, decided]) await post(member, `${meeting.path}/meal/candidates`, { name: '국밥' });
  await post(leader, `${voting.path}/meal/close`);
  await post(leader, `${voting.path}/meal/open-voting`);
  const [{ id: candidateId }] = (await meal(voting)).candidates;
  await post(member, `${voting.path}/meal/votes`, { candidateId });
  await post(leader, `${decided.path}/meal/close`);
  await post(leader, `${decided.path}/meal/finalize-random`);
  await remove(leader);

  assert.deepEqual((await meal(collecting)).candidates, []);
  assert.deepEqual((await meal(voting)).candidates.map(({ name, votes }) => [name, votes]), [['국밥', 0]]);
  assert.equal((await meal(decided)).result.name, '국밥');
});

test('posts and comments keep the name, and the team can still be deleted', async (t) => {
  const { as, remove, post, leader, member, teamPath } = await fixture(t);
  const created = await post(member, `${teamPath}/posts`, { title: '회의록', body: '내용' });
  await post(member, `${teamPath}/posts/${created.post.id}/comments`, { body: '댓글' });
  await remove(leader);
  const { body } = await as(leader, `${teamPath}/posts/${created.post.id}`);
  assert.deepEqual([body.post.authorName, body.comments[0].authorName], ['팀원', '팀원']);
  assert.equal((await as(leader, teamPath, { method: 'DELETE' })).status, 204);
});

test('a member leaves on their own, keeps the invite code and may join again', async (t) => {
  const { db, as, readTeam, create, answer, post, meal, time, confirm, leader, member, outsider, team, teamPath } = await fixture(t);
  const leave = (user) => as(user, `${teamPath}/leave`, { method: 'POST', data: {} });
  const [open, confirmed] = [await create(member), await create(leader)];
  await answer(member, open);
  await answer(member, confirmed);
  await confirm(confirmed);
  await post(member, `${open.path}/meal/candidates`, { name: '국밥' });
  const created = await post(member, `${teamPath}/posts`, { title: '회의록', body: '내용' });
  await post(member, `${teamPath}/posts/${created.post.id}/comments`, { body: '댓글' });

  assert.equal((await leave(outsider)).body.code, 'TEAM_FORBIDDEN');
  const refused = await leave(leader);
  assert.deepEqual([refused.status, refused.body.code], [409, 'LEADER_CANNOT_LEAVE']);
  assert.equal((await leave(member)).status, 204);

  assert.equal((await as(member, teamPath)).body.code, 'TEAM_FORBIDDEN');
  assert.equal((await leave(member)).status, 403);
  const after = await readTeam();
  assert.deepEqual(after.members.map(({ id }) => id), [leader.id]);
  assert.equal(after.team.inviteCode, team.inviteCode);
  assert.equal((await time(open)).responseCount, 0);
  assert.deepEqual((await meal(open)).candidates, []);
  assert.deepEqual((await time(confirmed)).result.userIds, []);
  const { body } = await as(leader, `${teamPath}/posts/${created.post.id}`);
  assert.deepEqual([body.post.authorName, body.comments[0].authorName], ['팀원', '팀원']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM meetings WHERE id = ?').get(open.id).n, 1);

  const joined = await as(member, '/teams/join', { data: { inviteCode: team.inviteCode } });
  assert.deepEqual([joined.status, joined.body.team.role], [201, 'MEMBER']);
  assert.equal((await readTeam()).team.memberCount, 2);
  assert.deepEqual((await time(confirmed)).result.userIds, [member.id]);
});

test('the leader hands the role to a member, who then leads alone', async (t) => {
  const { db, as, remove, readTeam, leader, member, outsider, team, teamPath } = await fixture(t);
  const transfer = (user, userId) => as(user, `${teamPath}/leader`, { data: { userId } });
  const refused = async (user, userId, status, code) => {
    const response = await transfer(user, userId);
    assert.deepEqual([response.status, response.body.code], [status, code]);
  };
  await refused(member, member.id, 403, 'LEADER_REQUIRED');
  await refused(outsider, outsider.id, 403, 'TEAM_FORBIDDEN');
  await refused(leader, leader.id, 409, 'ALREADY_LEADER');
  await refused(leader, outsider.id, 404, 'MEMBER_NOT_FOUND');
  await refused(leader, 'x', 400, 'INVALID_INPUT');
  await refused(leader, undefined, 400, 'INVALID_INPUT');

  assert.equal((await transfer(leader, member.id)).status, 204);
  const roles = Object.fromEntries((await readTeam()).members.map(({ id, role }) => [id, role]));
  assert.deepEqual(roles, { [leader.id]: 'MEMBER', [member.id]: 'LEADER' });
  assert.equal((await as(member, teamPath)).body.team.role, 'LEADER');
  assert.equal((await transfer(leader, member.id)).body.code, 'LEADER_REQUIRED');
  assert.equal((await remove(leader, member)).body.code, 'LEADER_REQUIRED');
  assert.equal((await as(member, teamPath, { method: 'PATCH', data: { name: '새 이름' } })).status, 204);
  assert.equal((await as(member, `${teamPath}/leave`, { method: 'POST', data: {} })).body.code, 'LEADER_CANNOT_LEAVE');
  assert.equal((await as(leader, `${teamPath}/leave`, { method: 'POST', data: {} })).status, 204);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND role = 'LEADER'").get(team.id).n, 1);
});

test('a member removed meanwhile cannot become leader, and the old leader stays', async (t) => {
  const { db, as, remove, readTeam, leader, member, teamPath } = await fixture(t);
  await remove(leader);
  const response = await as(leader, `${teamPath}/leader`, { data: { userId: member.id } });
  assert.deepEqual([response.status, response.body.code], [404, 'MEMBER_NOT_FOUND']);
  assert.equal((await readTeam()).team.role, 'LEADER');

  // A failure after the demotion rolls the whole transfer back.
  db.exec(`CREATE TRIGGER fail_promotion BEFORE UPDATE OF role ON team_members WHEN NEW.role = 'LEADER'
    BEGIN SELECT RAISE(ABORT, 'test'); END`);
  const joined = await as(member, '/teams/join', { data: { inviteCode: (await readTeam()).team.inviteCode } });
  assert.equal(joined.status, 201);
  assert.equal((await as(leader, `${teamPath}/leader`, { data: { userId: member.id } })).status, 500);
  const roles = Object.fromEntries((await readTeam()).members.map(({ id, role }) => [id, role]));
  assert.deepEqual(roles, { [leader.id]: 'LEADER', [member.id]: 'MEMBER' });
});
