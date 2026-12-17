import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const defaultDbPath = fileURLToPath(new URL('../data/app.sqlite', import.meta.url));
const migrations = [
  '001-members-teams-meetings.sql',
  '002-meal-decisions.sql',
  '003-appointments-board.sql',
  '004-meeting-dates.sql',
  '005-time-responses.sql',
  '006-team-board.sql',
  '007-timeless-meetings.sql',
  '008-meal-skips.sql',
  '009-short-invite-codes.sql',
  '010-meeting-participants.sql',
  '011-removed-members.sql',
];

function withTransaction(db, begin, work) {
  db.exec(begin);
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function withReadTransaction(db, read) {
  return withTransaction(db, 'BEGIN', read);
}

export function withWriteTransaction(db, write) {
  return withTransaction(db, 'BEGIN IMMEDIATE', write);
}

export function openDb(path = process.env.DB_PATH || defaultDbPath) {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);

  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    withWriteTransaction(db, () => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version > migrations.length) {
        throw new Error(`지원하지 않는 DB 스키마 버전입니다 (${version}).`);
      }

      for (const migration of migrations.slice(version)) {
        const url = new URL(`../db/migrations/${migration}`, import.meta.url);
        db.exec(readFileSync(url, 'utf8'));
      }

      if (version < migrations.length) {
        db.exec(`PRAGMA user_version = ${migrations.length}`);
      }
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
