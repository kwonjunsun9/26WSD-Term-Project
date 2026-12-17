import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { test } from 'node:test';
import { password, startApp } from './helpers.js';

test('회원가입과 로그인은 비밀번호와 세션 원문을 숨기고 로그아웃은 세션을 삭제한다', async (t) => {
  const { db, request, register } = await startApp(t);
  const first = await register('tester1', '첫사용자');
  const second = await register('tester2');
  assert.deepEqual(first.body.user, { id: 1, username: 'tester1', displayName: '첫사용자' });
  assert.match(first.setCookie, /HttpOnly/);
  assert.match(first.setCookie, /SameSite=Lax/);
  assert.match(first.setCookie, /Max-Age=604800/);
  assert.doesNotMatch(first.setCookie, /; Secure/);

  const [firstRow, secondRow] = db.prepare('SELECT password_salt, password_hash FROM users ORDER BY id').all();
  assert.match(firstRow.password_salt, /^[a-f\d]{32}$/);
  assert.match(firstRow.password_hash, /^[a-f\d]{128}$/);
  assert.notEqual(firstRow.password_salt, secondRow.password_salt);
  assert.notEqual(firstRow.password_hash, secondRow.password_hash);
  const rawToken = first.cookie.slice(first.cookie.indexOf('=') + 1);
  const storedSession = db.prepare('SELECT token_hash, expires_at FROM sessions WHERE user_id = ?').get(first.body.user.id);
  assert.equal(storedSession.token_hash, createHash('sha256').update(rawToken).digest('hex'));
  assert.ok(Date.parse(storedSession.expires_at) > Date.now());
  assert.deepEqual((await request('/me', { cookie: first.cookie })).body, first.body);

  const duplicate = await request('/auth/register', { data: { username: 'TESTER1', password, displayName: '중복' } });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, 'USERNAME_TAKEN');
  const rejected = await request('/auth/login', { data: { username: 'tester1', password: 'wrong-pass' } });
  assert.equal(rejected.status, 401);
  assert.equal(rejected.body.code, 'INVALID_CREDENTIALS');
  assert.equal(rejected.cookie, undefined);

  const login = await request('/auth/login', { cookie: first.cookie, data: { username: 'TESTER1', password } });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body, first.body);
  assert.notEqual(login.cookie, first.cookie);
  assert.equal((await request('/me', { cookie: first.cookie })).status, 401);
  assert.equal((await request('/me', { cookie: login.cookie })).status, 200);
  const logout = await request('/auth/logout', { method: 'POST', cookie: login.cookie });
  assert.equal(logout.status, 204);
  assert.match(logout.setCookie, /Expires=Thu, 01 Jan 1970/);
  assert.equal((await request('/me', { cookie: login.cookie })).status, 401);
  assert.equal(db.prepare('SELECT count(*) AS count FROM sessions WHERE user_id = ?').get(first.body.user.id).count, 0);
  assert.equal((await request('/me', { cookie: second.cookie })).status, 200);
});

test('닉네임은 다른 사람과 겹칠 수 없고 로그인한 본인만 바꾼다', async (t) => {
  const { db, request, register } = await startApp(t);
  const first = await register('tester1', '민트Tea');
  const second = await register('tester2', '레몬');
  for (const displayName of ['민트Tea', '민트tea', '민트Tea'.normalize('NFD')]) {
    const rejected = await request('/auth/register', { data: { username: 'tester3', password, displayName } });
    assert.deepEqual([rejected.status, rejected.body.code, rejected.cookie], [409, 'NICKNAME_TAKEN', undefined]);
  }
  assert.equal(db.prepare('SELECT count(*) AS count FROM users').get().count, 2);

  const rename = (cookie, displayName) => request('/me', { method: 'PATCH', cookie, data: { displayName } });
  assert.equal((await rename(undefined, '라임')).status, 401);
  for (const displayName of ['민', '가나다라마바사아자', '민트 1', '', 12, undefined]) {
    assert.equal((await rename(second.cookie, displayName)).status, 400);
  }
  const taken = await rename(second.cookie, '민트TEA');
  assert.deepEqual([taken.status, taken.body.code], [409, 'NICKNAME_TAKEN']);
  assert.equal((await request('/me', { cookie: second.cookie })).body.user.displayName, '레몬');

  const check = async (displayName, cookie) =>
    (await request(`/auth/nickname?${new URLSearchParams({ displayName })}`, { cookie })).body.available;
  assert.equal(await check('민트tea'), false);
  assert.equal(await check('라임'), true);
  assert.deepEqual([await check('민트Tea', first.cookie), await check('민트Tea', second.cookie)], [true, false]);
  assert.equal((await request('/auth/nickname?displayName=a%20b')).status, 400);
  assert.equal((await request('/auth/nickname')).status, 400);

  // The own name in another case is free, and a name given up can be used by someone else.
  assert.equal((await rename(first.cookie, '민트TEA')).status, 200);
  const renamed = await rename(first.cookie, '라임');
  assert.deepEqual(renamed.body.user, { ...first.body.user, displayName: '라임' });
  assert.deepEqual((await request('/me', { cookie: first.cookie })).body, renamed.body);
  assert.equal((await rename(second.cookie, '민트Tea')).status, 200);
});

test('회원가입은 각 입력 규칙을 검사하고 최소·최대 길이의 계정은 로그인할 수 있다', async (t) => {
  const { db, request } = await startApp(t);
  const shortest = { username: 'user01', password: 'Abc1!2', displayName: '민트' };
  const invalid = [
    ['username', ['user1', 'A1234567890123456', 'user_01', ' user01', 'user01\n', '민트1234', 123456]],
    ['password', ['A1!xy', 'Abc1234567890123!', 'abcdef!', '123456!', 'Abc123', 'Abc1 !', 'Abc1!2\n']],
    ['displayName', ['민', '가나다라마바사아자', '민트_1', '민트 1', '민트😀', '민트\n']],
  ];
  for (const [field, values] of invalid) {
    for (const value of values) {
      const result = await request('/auth/register', { data: { ...shortest, [field]: value } });
      assert.equal(result.status, 400, field);
      assert.equal(result.body.code, 'INVALID_INPUT');
      assert.equal(result.cookie, undefined);
    }
  }
  assert.equal(db.prepare('SELECT count(*) AS count FROM users').get().count, 0);

  const longest = { username: 'A123456789012345', password: 'Ab1[]{}()!~_-+@#', displayName: '민트AB12가나' };
  for (const { username, password, displayName } of [shortest, longest]) {
    const registered = await request('/auth/register', { data: { username, password, displayName } });
    assert.equal(registered.status, 201);
    assert.equal(registered.body.user.displayName, displayName);
    const login = await request('/auth/login', { data: { username, password } });
    assert.equal(login.status, 200);
    assert.deepEqual(login.body, registered.body);
  }
});

test('기존 계정은 예전 형식의 아이디와 비밀번호로 계속 로그인할 수 있다', async (t) => {
  const { db, request } = await startApp(t);
  const username = 'legacy_user';
  const password = 'legacy-test-password';
  const salt = '0123456789abcdef0123456789abcdef';
  const hash = scryptSync(password, salt, 64, { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
  db.prepare('INSERT INTO users (username, display_name, password_salt, password_hash) VALUES (?, ?, ?, ?)')
    .run(username, '기존 사용자', salt, hash.toString('hex'));
  const login = await request('/auth/login', { data: { username, password } });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body.user, { id: 1, username, displayName: '기존 사용자' });
});

test('HTTPS용 세션 쿠키는 Secure를 붙이고 서버에서 만료된 세션을 거절한다', async (t) => {
  const { db, request, register } = await startApp(t, { secureCookie: true });
  const { cookie, setCookie } = await register('expired1');
  assert.match(setCookie, /; Secure/);
  db.prepare('UPDATE sessions SET expires_at = ?').run('2000-01-01T00:00:00.000Z');
  const expired = await request('/me', { cookie });
  assert.equal(expired.status, 401);
  assert.equal(expired.body.code, 'AUTH_REQUIRED');
});

test('팀의 회의는 같은 팀만 볼 수 있고 생성과 초대 코드 조회는 팀원 누구나 할 수 있다', async (t) => {
  const { db, request, register } = await startApp(t);
  const [leader, member, outsider] = await Promise.all([
    register('leader1'), register('member1'), register('other001'),
  ]);
  const created = await request('/teams', { cookie: leader.cookie, data: { name: '설계팀' } });
  assert.equal(created.status, 201);
  const { team } = created.body;
  assert.equal(team.role, 'LEADER');
  assert.match(team.inviteCode, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.deepEqual((await request('/teams', { cookie: leader.cookie })).body.teams, [team]);
  const teamPath = `/teams/${team.id}`;

  const invalidCode = await request('/teams/join', { cookie: member.cookie, data: { inviteCode: 'wrong-code' } });
  assert.equal(invalidCode.status, 404);
  const join = () => request('/teams/join', { cookie: member.cookie, data: { inviteCode: team.inviteCode } });
  const joined = await Promise.all([join(), join()]);
  assert.deepEqual(joined.map((result) => result.status).sort(), [201, 409]);
  const memberTeam = { ...team, role: 'MEMBER' };
  assert.deepEqual(joined.find((result) => result.status === 201).body.team, memberTeam);
  assert.deepEqual((await request('/teams', { cookie: member.cookie })).body.teams, [memberTeam]);
  const rejoin = await request('/teams/join', { cookie: leader.cookie, data: { inviteCode: team.inviteCode } });
  assert.equal(rejoin.status, 409);

  const otherTeam = await request('/teams', { cookie: outsider.cookie, data: { name: '다른 팀' } });
  assert.equal(otherTeam.status, 201);
  const otherTeamPath = `/teams/${otherTeam.body.team.id}`;

  const createMeetingPath = `${teamPath}/meetings`;
  const data = { title: '주간 회의', description: '역할별 접근 확인' };
  const meetingResult = await request(createMeetingPath, { cookie: leader.cookie, data });
  assert.equal(meetingResult.status, 201);
  const { meeting } = meetingResult.body;
  assert.deepEqual(meeting, {
    id: meeting.id, teamId: team.id, createdBy: leader.body.user.id, ...data, createdAt: meeting.createdAt,
  });
  assert.ok(Number.isFinite(Date.parse(meeting.createdAt)));
  const meetingSummary = { id: meeting.id, title: meeting.title, createdAt: meeting.createdAt };
  const meetingPath = `${createMeetingPath}/${meeting.id}`;

  for (const [account, expectedTeam] of [[leader, team], [member, memberTeam]]) {
    const detail = await request(teamPath, { cookie: account.cookie });
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.team, { ...expectedTeam, memberCount: 2 });
    assert.equal(detail.body.meetings.length, 1);
    assert.partialDeepStrictEqual(detail.body.meetings[0], meetingSummary);
    const meetingDetail = await request(meetingPath, { cookie: account.cookie });
    assert.equal(meetingDetail.status, 200);
    assert.partialDeepStrictEqual(meetingDetail.body, { meeting, role: expectedTeam.role });
  }

  for (const path of [teamPath, meetingPath]) {
    const forbidden = await request(path, { cookie: outsider.cookie });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.code, 'TEAM_FORBIDDEN');
    assert.equal((await request(path)).status, 401);
  }
  assert.equal((await request(`${otherTeamPath}/meetings/${meeting.id}`, { cookie: outsider.cookie })).status, 404);
  const memberCreate = await request(createMeetingPath, { cookie: member.cookie, data });
  assert.equal(memberCreate.status, 201);
  assert.equal(memberCreate.body.meeting.createdBy, member.body.user.id);
  assert.equal((await request(createMeetingPath, { cookie: outsider.cookie, data })).status, 403);
  assert.equal((await request(createMeetingPath, { data })).status, 401);
  assert.equal(db.prepare('SELECT count(*) AS count FROM meetings').get().count, 2);
});
