import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const defaultDbPath = fileURLToPath(new URL('../data/app.sqlite', import.meta.url));
const migrations = ['001-members-teams-meetings.sql'];

export function openDb(path = process.env.DB_PATH || defaultDbPath) {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);

  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    db.exec('BEGIN IMMEDIATE');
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

    db.exec('COMMIT');
    return db;
  } catch (error) {
    try {
      if (db.isTransaction) db.exec('ROLLBACK');
    } finally {
      db.close();
    }
    throw error;
  }
}
