import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDb } from '../src/db.js';
import { assertSchemaVersion, createTempDbDirectory, meetingFixture } from './helpers.js';

test('upgrading version 2 preserves the meeting and meal and only backfills once', (t) => {
  const { path, cleanup } = createTempDbDirectory();
  t.after(cleanup);
  const original = new DatabaseSync(path);
  try {
    for (const file of ['001-members-teams-meetings.sql', '002-meal-decisions.sql']) {
      original.exec(readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), 'utf8'));
    }
    original.exec(`
      PRAGMA user_version = 2;
      INSERT INTO users VALUES (1, 'leader', 'Leader', 'salt', 'hash');
      INSERT INTO teams VALUES (2, 'Team', 'invite');
      INSERT INTO team_members VALUES (2, 1, 'LEADER');
      INSERT INTO meetings VALUES (3, 2, 1, 'Weekly', 'Agenda', '2026-01-01T00:00:00.000Z');
      INSERT INTO meal_decisions VALUES (3, 'CLOSED');
    `);
  } finally {
    original.close();
  }

  const db = openDb(path);
  let meeting;
  try {
    assertSchemaVersion(db);
    meeting = db.prepare('SELECT * FROM meetings WHERE id = 3').get();
    assert.deepEqual({ ...meeting }, {
      id: 3, team_id: 2, created_by: 1, title: 'Weekly', description: 'Agenda',
      created_at: '2026-01-01T00:00:00.000Z', state: 'RECRUITING',
      date_start: meeting.date_start, date_end: meeting.date_start,
      day_start_min: 540, day_end_min: 1080, duration_min: 60,
      deadline_at: meeting.deadline_at, canceled_at: null,
      kind: null, date_mode: 'RANGE', timeless: 0,
    });
    assert.ok(Date.parse(meeting.deadline_at) > Date.now());
    assert.ok(Date.parse(meeting.deadline_at) < Date.parse(`${meeting.date_start}T00:00:00+09:00`));
    assert.throws(() => db.exec("UPDATE meetings SET state = 'INVALID'"), /CHECK constraint failed/);
    db.exec("UPDATE meetings SET state = 'CLOSED', duration_min = 90");
  } finally {
    db.close();
  }

  const reopened = openDb(path);
  try {
    assertSchemaVersion(reopened);
    assert.deepEqual({ ...reopened.prepare('SELECT * FROM meetings').get() },
      { ...meeting, state: 'CLOSED', duration_min: 90 });
    assert.equal(reopened.prepare('SELECT state FROM meal_decisions WHERE meeting_id = 3').get().state, 'CLOSED');
    assert.equal(reopened.prepare('SELECT total_changes() AS count').get().count, 0);
  } finally {
    reopened.close();
  }
});

test('looking up comments by team and post uses comments_by_post', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const plan = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT * FROM comments WHERE team_id = ? AND post_id = ?
  `).get(1, 2);
  assert.match(plan.detail, /USING INDEX comments_by_post\b/);
});

test('comments reference a post in the same team and cascade with it', async (t) => {
  const { db, team, otherTeam, leader, member, outsider } = await meetingFixture(t);
  const post = db.prepare("INSERT INTO posts (team_id, author_id, title, body) VALUES (?, ?, 'Title', 'Body')");
  const { lastInsertRowid } = post.run(team.id, leader.id);
  const comment = db.prepare("INSERT INTO comments (team_id, post_id, author_id, body) VALUES (?, ?, ?, 'Reply')");
  const fk = /FOREIGN KEY constraint failed/;
  assert.throws(() => comment.run(otherTeam.id, lastInsertRowid, outsider.id), fk);
  assert.throws(() => comment.run(team.id, lastInsertRowid, outsider.id), fk);
  assert.throws(() => post.run(team.id, outsider.id), fk);
  assert.equal(comment.run(team.id, lastInsertRowid, member.id).changes, 1);
  db.prepare('DELETE FROM posts WHERE id = ?').run(lastInsertRowid);
  assert.equal(db.prepare('SELECT count(*) AS count FROM comments').get().count, 0);
});

test('time slots and results require membership in the meeting team', async (t) => {
  const { db, team, otherTeam, member, outsider, meeting } = await meetingFixture(t);
  const slot = '2026-12-20T00:00:00.000Z';
  for (const sql of [
    'INSERT INTO availability (team_id, meeting_id, user_id, slot_start) VALUES (?, ?, ?, ?)',
    'INSERT INTO time_results (team_id, meeting_id, finalized_by, start_at) VALUES (?, ?, ?, ?)',
  ]) {
    const insert = db.prepare(sql);
    assert.throws(() => insert.run(team.id, meeting.id, outsider.id, slot), /FOREIGN KEY constraint failed/);
    assert.throws(() => insert.run(otherTeam.id, meeting.id, outsider.id, slot), /FOREIGN KEY constraint failed/);
    insert.run(team.id, meeting.id, member.id, slot);
    assert.throws(() => insert.run(team.id, meeting.id, member.id, slot), /UNIQUE constraint failed/);
  }
});
