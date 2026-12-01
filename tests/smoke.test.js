import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { readInviteCode, withInvite } from '../public/invite.js';

test('홈과 상태 API가 같은 서버에서 응답한다', async (t) => {
  const db = openDb(':memory:');
  const server = createApp({ db }).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const home = await fetch(baseUrl);
  assert.equal(home.status, 200);
  const markup = await home.text();
  assert.match(markup, /<a class="hero-title-link" href="\/">DO Eat<span>\?<\/span><\/a>/);
  assert.match(markup, /id="invite-form"/);
  assert.match(markup, /id="roulette-dialog"/);

  for (const path of ['/home.css', '/home.js', '/fonts/KakaoBigSans-Regular.woff2']) {
    const asset = await fetch(`${baseUrl}${path}`);
    assert.equal(asset.status, 200, path);
    assert.ok((await asset.arrayBuffer()).byteLength > 0, path);
  }

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const missing = await fetch(`${baseUrl}/api/missing`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'NOT_FOUND');
});

test('홈에서 초대 코드와 링크를 읽고 로그인 경로에 코드를 보존한다', () => {
  const code = '0123456789ABCDEF01234567';
  const link = new URL(withInvite('/', code), 'https://example.test');
  assert.equal(readInviteCode(`  ${code.toLowerCase()}  `), code);
  assert.equal(readInviteCode(link.href), code);
  assert.equal(withInvite('/login', code), `/login?invite=${code}`);
  assert.equal(withInvite('/login', null), '/login');
  assert.equal(readInviteCode('https://example.test/?invite=invalid'), null);
  assert.equal(readInviteCode(`file:///index.html?invite=${code}`), null);
});

test('파일 DB를 다시 열어도 데이터와 외래 키 제약이 유지된다', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'what-to-eat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'app.sqlite');
  const db = openDb(path);
  try {
    db.exec(`
      INSERT INTO teams (id, name, invite_code) VALUES (1, '설계팀', 'test-invite');
      INSERT INTO users (id, username, display_name, password_salt, password_hash)
        VALUES (1, 'tester', '테스트 사용자', 'test-salt', 'test-hash');
    `);
  } finally {
    db.close();
  }

  const reopened = openDb(path);
  try {
    assert.equal(reopened.prepare('SELECT name FROM teams WHERE id = 1').get().name, '설계팀');
    const insertMeeting = reopened.prepare('INSERT INTO meetings (team_id, created_by, title) VALUES (?, ?, ?)');
    assert.throws(() => insertMeeting.run(1, 1, '첫 회의'), /FOREIGN KEY constraint failed/);
  } finally {
    reopened.close();
  }
});
