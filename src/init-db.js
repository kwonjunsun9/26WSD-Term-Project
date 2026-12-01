import { openDb } from './db.js';

openDb().close();
console.log('SQLite 스키마 준비 완료');
