import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

export function createTempDbDirectory() {
  const dir = mkdtempSync(join(tmpdir(), 'what-to-eat-'));
  return {
    path: join(dir, 'app.sqlite'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export function assertSchemaVersion(db) {
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 11);
}

export const password = 'Stage2!test';

export async function startApp(t, { dbPath = ':memory:', ...options } = {}) {
  const db = openDb(dbPath);
  const server = createApp({ db, secureCookie: false, ...options }).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { cookie, data, method = data === undefined ? 'GET' : 'POST', fetchSite } = {}) {
    const headers = new Headers();
    if (cookie) headers.set('Cookie', cookie);
    if (data !== undefined) headers.set('Content-Type', 'application/json');
    if (fetchSite) headers.set('Sec-Fetch-Site', fetchSite);
    const response = await fetch(`${baseUrl}/api${path}`, { method, headers, body: JSON.stringify(data) });
    const setCookie = response.headers.get('set-cookie');
    return {
      status: response.status,
      body: response.status === 204 ? undefined : await response.json(),
      setCookie,
      cookie: setCookie?.split(';')[0],
    };
  }

  async function register(username, displayName = username) {
    const result = await request('/auth/register', { data: { username, displayName, password } });
    assert.equal(result.status, 201);
    return result;
  }

  return { db, baseUrl, request, register };
}

export function startFileApp(t, dbPath) {
  return startApp(t, { dbPath });
}

export async function meetingFixture(t, dbPath, suffix = '') {
  const { db, request, register } = await startApp(t, { dbPath });
  async function account(username, displayName) {
    const response = await register(username, displayName);
    return { ...response.body.user, cookie: response.cookie };
  }
  const [leader, member, outsider] = await Promise.all([
    account('leader1', '팀장'), account('member1', '팀원'), account('outsider', '다른팀장'),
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

  let meetingNumber = 0;
  async function createMeeting(account = leader, teamId = team.id) {
    const path = `/teams/${teamId}/meetings`;
    const response = await request(path, { cookie: account.cookie, data: { title: `주간 회의 ${++meetingNumber}` } });
    assert.equal(response.status, 201);
    const id = response.body.meeting.id;
    return { id, path: `${path}/${id}${suffix}` };
  }
  const meeting = await createMeeting();
  return { db, request, leader, member, outsider, team, otherTeam, meeting, createMeeting };
}
