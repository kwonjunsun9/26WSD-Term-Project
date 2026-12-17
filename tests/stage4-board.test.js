import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meetingFixture } from './helpers.js';

const draft = { title: 'Notice', body: 'Details' };

async function fixture(t) {
  const context = await meetingFixture(t, ':memory:');
  const { request, leader, member, team } = context;
  const board = `/teams/${team.id}/posts`;
  const send = (user, method, suffix = '', data) =>
    request(board + suffix, { cookie: user?.cookie, method, data });

  async function createPost(data = draft, user = leader) {
    const result = await send(user, 'POST', '', data);
    assert.equal(result.status, 201);
    return '/' + result.body.post.id;
  }

  async function reply(path, user = member, body = 'Hello') {
    const result = await send(user, 'POST', path + '/comments', { body });
    assert.equal(result.status, 201);
    return '/comments/' + result.body.comment.id;
  }

  return { ...context, send, createPost, reply };
}

test('post and comment CRUD, ordering and list metadata', async (t) => {
  const { send, leader, member, createPost, reply, db } = await fixture(t);
  const path = await createPost();
  const comment = await reply(path);
  await reply(path, leader, 'Thanks');
  const newest = await createPost({ ...draft, title: 'Next' });
  const edit = await send(leader, 'PATCH', path, { title: 'Updated' });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.post.body, draft.body);
  assert.equal((await send(member, 'PATCH', comment, { body: 'Edited' })).status, 200);
  const detail = await send(member, 'GET', path);
  assert.equal(detail.status, 200);
  const { post, comments } = detail.body;
  assert.equal(post.title, 'Updated');
  assert.equal(post.authorId, leader.id);
  assert.deepEqual(comments.map(c => c.body), ['Edited', 'Thanks']);
  assert.deepEqual(comments.map(c => c.authorName), [member.displayName, leader.displayName]);
  const { posts } = (await send(member, 'GET')).body;
  assert.deepEqual(posts.map(p => '/' + p.id), [newest, path]);
  assert.equal(posts[0].commentCount, 0);
  assert.equal(posts[1].body, draft.body);
  assert.equal(posts[1].authorName, leader.displayName);
  assert.equal(posts[1].commentCount, 2);
  assert.equal((await send(member, 'DELETE', comment)).status, 204);
  assert.equal((await send(member, 'DELETE', comment)).status, 404);
  assert.equal((await send(leader, 'DELETE', path)).status, 204);
  assert.equal((await send(member, 'GET', path)).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM comments').get().n, 0);
});

test('every member can post, but only the author can change a post or comment', async (t) => {
  const { send, leader, member, outsider, createPost, reply } = await fixture(t);
  const path = await createPost();
  const comment = await reply(path);
  const byMember = await createPost(draft, member);
  assert.equal((await send(null, 'GET')).status, 401);
  for (const [method, suffix] of [['GET', ''], ['POST', ''], ['GET', path], ['POST', path + '/comments']]) {
    const result = await send(outsider, method, suffix, method === 'POST' ? draft : undefined);
    assert.equal(result.body.code, 'TEAM_FORBIDDEN');
  }
  for (const method of ['PATCH', 'DELETE']) {
    for (const [user, target] of [[member, path], [leader, byMember], [leader, comment]]) {
      assert.equal((await send(user, method, target, draft)).body.code, 'AUTHOR_REQUIRED');
    }
  }
  assert.equal((await send(member, 'PATCH', byMember, { title: 'Mine' })).status, 200);
  assert.equal((await send(member, 'DELETE', byMember)).status, 204);
  assert.equal((await send(member, 'GET')).body.posts.length, 1);
});

test('the board needs no meeting and outlives a deleted one', async (t) => {
  const { db, request, leader, member, meeting, send, createPost, reply } = await fixture(t);
  for (const state of ['RECRUITING', 'CLOSED', 'CANCELED', 'CONFIRMED']) {
    db.prepare('UPDATE meetings SET state = ? WHERE id = ?').run(state, meeting.id);
    await reply(await createPost());
  }
  assert.equal((await request(meeting.path, { method: 'DELETE', cookie: leader.cookie })).status, 204);
  const { posts } = (await send(member, 'GET')).body;
  assert.deepEqual(posts.map(post => post.commentCount), [1, 1, 1, 1]);
});

test('another team cannot reference posts or comments', async (t) => {
  const { request, outsider, otherTeam, createPost, reply } = await fixture(t);
  const path = await createPost();
  const comment = await reply(path);
  const root = `/teams/${otherTeam.id}/posts`;
  const options = { cookie: outsider.cookie, data: draft };
  assert.equal((await request(root + path, { cookie: outsider.cookie })).status, 404);
  assert.equal((await request(root + path + '/comments', options)).status, 404);
  assert.equal((await request(root + comment, { ...options, method: 'PATCH' })).status, 404);
  assert.deepEqual((await request(root, { cookie: outsider.cookie })).body.posts, []);
});

test('post and comment length limits apply to creation and editing', async (t) => {
  const { send, member, leader, createPost, reply } = await fixture(t);
  const path = await createPost({ title: 'a'.repeat(32), body: 'b'.repeat(2000) });
  const comment = await reply(path, member, 'c'.repeat(500));
  for (const data of [{ title: ' ' }, { title: 'a'.repeat(33) }, { body: '' }, { body: 'b'.repeat(2001) }]) {
    assert.equal((await send(leader, 'POST', '', { ...draft, ...data })).status, 400);
    assert.equal((await send(leader, 'PATCH', path, data)).status, 400);
  }
  for (const body of [' ', 'c'.repeat(501), null]) {
    assert.equal((await send(member, 'POST', path + '/comments', { body })).status, 400);
    assert.equal((await send(member, 'PATCH', comment, { body })).status, 400);
  }
});

test('failure after cascading delete rolls back the post and comments', async (t) => {
  const { db, send, leader, createPost, reply } = await fixture(t);
  const path = await createPost();
  await reply(path);
  db.exec(`
    CREATE TRIGGER fail_delete AFTER DELETE ON posts
    BEGIN SELECT RAISE(FAIL, 'forced delete failure'); END;
  `);
  const log = t.mock.method(console, 'error', () => {});
  assert.equal((await send(leader, 'DELETE', path)).status, 500);
  assert.match(log.mock.calls[0].arguments[0].message, /forced delete failure/);
  const result = await send(leader, 'GET', path);
  assert.equal(result.status, 200);
  assert.equal(result.body.comments[0].body, 'Hello');
});
