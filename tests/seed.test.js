import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readInviteCode } from '../public/invite.js';
import { signupRules } from '../public/signup-rules.js';
import { openDb } from '../src/db.js';
import { seedDb } from '../src/seed.js';
import { createTempDbDirectory, password, startApp } from './helpers.js';

const tables = [
  'users', 'teams', 'team_members', 'meetings', 'availability', 'time_responses', 'time_results',
  'meal_decisions', 'meal_candidates', 'meal_skips', 'posts', 'comments',
];
const snapshot = db => tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
const count = (db, table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;

async function seededApp(t) {
  const app = await startApp(t);
  assert.equal(seedDb(app.db, { password }), true);
  async function login(username) {
    const response = await app.request('/auth/login', { data: { username, password } });
    assert.equal(response.status, 200);
    return response.cookie;
  }
  async function get(path, cookie) {
    const response = await app.request(path, { cookie });
    assert.equal(response.status, 200, path);
    return response.body;
  }
  return { ...app, login, get };
}

test('every seeded user follows the signup rules, can log in and has the right role', async t => {
  const { db, request, login, get } = await seededApp(t);
  const users = db.prepare('SELECT username, display_name AS displayName FROM users ORDER BY id').all();
  assert.equal(users.length, 5);
  const teamId = db.prepare('SELECT id FROM teams').get().id;
  const roles = [];
  for (const user of users) {
    for (const field of ['username', 'displayName']) assert.match(user[field], signupRules[field].pattern);
    const cookie = await login(user.username);
    const { teams } = await get('/teams', cookie);
    roles.push(teams[0]?.role);
    if (!teams.length) assert.equal((await request(`/teams/${teamId}`, { cookie })).status, 403);
  }
  assert.deepEqual(roles, ['LEADER', 'MEMBER', 'MEMBER', 'MEMBER', undefined]);
});

test('the four meetings are readable and ready to demonstrate', async t => {
  const { request, login, get } = await seededApp(t);
  const cookie = await login('testleader01');
  const [team] = (await get('/teams', cookie)).teams;
  assert.equal(readInviteCode(`https://example.com/?invite=${team.inviteCode}`), team.inviteCode);
  const { meetings } = await get(`/teams/${team.id}`, cookie);
  assert.equal(meetings.length, 4);

  const byState = {};
  for (const { id } of meetings) {
    const path = `/teams/${team.id}/meetings/${id}`;
    const { time } = await get(`${path}/time`, cookie);
    const { status, body: { meal } } = await request(`${path}/meal`, { cookie });
    assert.equal(status, time.state === 'CANCELED' ? 409 : 200, time.state);
    assert.equal(time.headcount, 4);
    byState[time.state] = { path, time, meal };
  }
  const { RECRUITING, CLOSED, CONFIRMED, CANCELED } = byState;

  assert.equal(RECRUITING.time.responseCount, 3);
  assert.ok(Date.parse(RECRUITING.time.deadlineAt) > Date.now());
  const resubmitted = await request(`${RECRUITING.path}/time/availability`, {
    method: 'PUT', cookie, data: { slots: RECRUITING.time.mySlots },
  });
  assert.equal(resubmitted.status, 204);

  assert.ok(CLOSED.time.responseCount >= 3);
  assert.equal(CLOSED.time.result, null);
  const confirmed = await request(`${CLOSED.path}/time/confirm`, {
    cookie, data: { startAt: CLOSED.time.priorities[0].startAt },
  });
  assert.equal(confirmed.status, 204);

  const top = CONFIRMED.time.priorities.filter(item => item.rank === 1);
  assert.ok(top.some(item => item.startAt === CONFIRMED.time.result.startAt));
  assert.equal(CONFIRMED.time.result.userIds.length, 4);
  assert.equal(CONFIRMED.meal.state, 'COLLECTING');
  assert.equal(CONFIRMED.meal.candidates.length, 3);
  const { posts } = await get(`/teams/${team.id}/posts`, cookie);
  assert.deepEqual(posts.map(post => post.commentCount), [2, 2]);
  const { post, comments } = await get(`/teams/${team.id}/posts/${posts[0].id}`, cookie);
  assert.equal(post.authorId, CONFIRMED.time.result.finalizedBy);
  assert.equal(comments.length, 2);
  assert.ok(comments.every(comment => comment.authorId !== post.authorId));

  assert.ok(CANCELED.time.canceledAt);
});

test('seeding again changes nothing, even with another password', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  assert.equal(seedDb(db, { password }), true);
  const before = snapshot(db);
  assert.equal(seedDb(db, { password }), false);
  assert.equal(seedDb(db, { password: `${password}2` }), false);
  assert.deepEqual(snapshot(db), before);
});

test('seeding after member removal preserves the rotated code and membership', async t => {
  const { db, login, request, get } = await seededApp(t);
  const cookie = await login('testleader01');
  const [team] = (await get('/teams', cookie)).teams;
  const { members } = await get(`/teams/${team.id}`, cookie);
  const member = members.find(user => user.role === 'MEMBER');
  assert.equal((await request(`/teams/${team.id}/members/${member.id}`, { cookie, method: 'DELETE' })).status, 204);
  const before = snapshot(db);
  assert.equal(seedDb(db, { password }), false);
  assert.deepEqual(snapshot(db), before);
});

test('a missing or invalid password writes nothing', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  assert.throws(() => seedDb(db), /SEED_PASSWORD/);
  for (const value of ['', 'short', 'onlyletters', 'NoSymbol123', `${password}TooLong!`]) {
    assert.throws(() => seedDb(db, { password: value }), /SEED_PASSWORD/);
  }
  assert.ok(tables.every(table => count(db, table) === 0));
});

test('an existing account with a demo username is left alone and the seed rolls back', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.prepare("INSERT INTO users (username, display_name, password_salt, password_hash) VALUES ('TestMember02', 'other', 's', 'h')")
    .run();
  const before = snapshot(db);
  assert.throws(() => seedDb(db, { password }), /testmember02/);
  assert.deepEqual(snapshot(db), before);
});

test('the command reads SEED_PASSWORD, can run twice and never prints the password', t => {
  const directory = createTempDbDirectory();
  t.after(directory.cleanup);
  const script = fileURLToPath(new URL('../src/seed.js', import.meta.url));
  function run(seedPassword) {
    const env = { ...process.env, DB_PATH: directory.path };
    delete env.SEED_PASSWORD;
    if (seedPassword !== undefined) env.SEED_PASSWORD = seedPassword;
    return spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  }

  for (const value of [undefined, 'weakvalue']) {
    const failed = run(value);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /^SEED_PASSWORD/);
    assert.doesNotMatch(failed.stderr, /weakvalue|\n\s+at /);
  }
  for (let i = 0; i < 2; i += 1) {
    const result = run(password);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!result.stdout.includes(password));
  }
  const db = openDb(directory.path);
  try {
    assert.equal(count(db, 'users'), 5);
    assert.equal(count(db, 'meetings'), 4);
  } finally {
    db.close();
  }
});
