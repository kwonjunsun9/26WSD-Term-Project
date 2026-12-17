import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTempDbDirectory, startApp } from './helpers.js';
import { openDb } from '../src/db.js';
import { readInviteCode, withInvite } from '../public/invite.js';

test('화면마다 공통 상단바가 표시되고 상태 API가 같은 서버에서 응답한다', async (t) => {
  const { baseUrl } = await startApp(t);

  const home = await fetch(baseUrl);
  assert.equal(home.status, 200);
  const markup = await home.text();
  assert.match(markup, /<title>DO Eat<\/title>/);
  assert.match(markup, /<a class="header-wordmark" href="\/" lang="en">DO Eat<\/a>/);
  assert.match(markup, /<ul id="meetings-popover"[^>]* popover/);
  assert.match(markup, /data-dialog="meetings"[^>]*>[\s\S]*?게시판\s*<\/button>/);
  assert.match(markup, /<a class="hero-title-link" href="\/">DO Eat<span>\?<\/span><\/a>/);
  assert.match(markup, /id="invite-form"/);
  assert.match(markup, /<a class="action primary" href="\/food-picker">뭐 먹지\?<\/a>/);
  assert.doesNotMatch(markup, /id="roulette-dialog"/);

  const header = markup.match(/<header class="masthead">[\s\S]*?<\/header>/)[0];
  assert.match(header, /<a class="nav-item" href="\/food-picker">[\s\S]*?뭐 먹지\?/);
  assert.match(header, /<a class="account-action" href="\/food-picker">[\s\S]*?메뉴 정하기/);
  for (const path of ['/login', '/register', '/teams', '/teams/1', '/teams/1/board', '/teams/1/meetings/1']) {
    const response = await fetch(baseUrl + path);
    assert.equal(response.status, 200, path);
    const page = await response.text();
    assert.ok(page.includes(header), path);
    assert.match(page, /id="meetings-dialog"/);
    assert.doesNotMatch(page, /id="roulette-dialog"/);
  }

  const foodPicker = await fetch(`${baseUrl}/food-picker`);
  assert.equal(foodPicker.status, 200);
  const foodPage = await foodPicker.text();
  assert.match(foodPage, /<a class="nav-item" href="\/food-picker" aria-current="page">/);
  assert.match(foodPage, /<main id="food-picker">/);
  assert.match(foodPage, /룰렛 돌리기/);
  assert.match(foodPage, /<div class="selected-summary">\s*<h3[^>]*>담은 메뉴<\/h3>\s*<span class="menu-count" aria-live="polite"><strong>0<\/strong>\/12<\/span>/);
  assert.match(foodPage, /<p class="selected-empty">담은 메뉴가 없습니다\.<\/p>/);
  assert.match(foodPage, /placeholder="예: 김치찌개"/);
  assert.match(foodPage, /id="meetings-dialog"/);
  assert.doesNotMatch(foodPage, /id="roulette-dialog"/);

  // Every page has the footer with the terms and privacy dialogs it opens.
  for (const path of ['/', '/food-picker', '/login', '/teams/1/meetings/1/meal']) {
    const page = await (await fetch(baseUrl + path)).text();
    for (const id of ['terms-dialog', 'privacy-dialog']) {
      assert.match(page, new RegExp(`<button class="footer-link" type="button" data-policy="${id}"`), path);
      assert.match(page, new RegExp(`<dialog id="${id}" class="policy-dialog"`), path);
    }
  }

  const mealPage = await fetch(`${baseUrl}/teams/1/meetings/1/meal`);
  assert.equal(mealPage.status, 200);
  assert.match(await mealPage.text(), /<main id="food-picker">/);

  for (const path of ['/home.css', '/home.js', '/intro.js', '/site.js', '/workspace.js', '/meeting-create.js', '/theme.js', '/fonts/KakaoBigSans-Regular.woff2', '/fonts/Pretendard-Regular.subset.woff2', '/fonts/Pretendard-SemiBold.subset.woff2', '/fonts/Pretendard-Bold.subset.woff2', '/fonts/Pretendard-OFL.txt', '/food-picker.css', '/food-picker.js', '/meeting-meal.js', '/food-picker-menus.js']) {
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
  const code = 'K7M2QX';
  const link = new URL(withInvite('/', code), 'https://example.test');
  assert.equal(readInviteCode(`  ${code.toLowerCase()}  `), code);
  assert.equal(readInviteCode(link.href), code);
  assert.equal(withInvite('/login', code), `/login?invite=${code}`);
  assert.equal(withInvite('/login', null), '/login');
  assert.equal(readInviteCode('https://example.test/?invite=invalid'), null);
  assert.equal(readInviteCode(`file:///index.html?invite=${code}`), null);
});

test('파일 DB를 다시 열어도 데이터와 외래 키 제약이 유지된다', (t) => {
  const { path, cleanup } = createTempDbDirectory();
  t.after(cleanup);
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
