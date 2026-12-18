import { randomBytes, scryptSync } from 'node:crypto';
import { signupRules } from '../public/signup-rules.js';
import { openDb, withWriteTransaction } from './db.js';

// Must match the parameters in auth.js, otherwise seeded users cannot log in.
const scryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const hour = 60 * 60 * 1000;
const inviteCode = 'DEAT26';
const teamName = '웹서비스설계 팀플';

const users = [
  { username: 'testleader01', displayName: '팀장테스트1', role: 'LEADER' },
  { username: 'testmember01', displayName: '팀원테스트2', role: 'MEMBER' },
  { username: 'testmember02', displayName: '팀원테스트3', role: 'MEMBER' },
  { username: 'testmember03', displayName: '팀원테스트4', role: 'MEMBER' },
  { username: 'testguest01', displayName: '외부인테스트1', role: null },
];

// Days are offsets from today in Seoul; hours are Seoul time.
// Each availability entry is [day, from, to) in hours.
const meetings = [
  {
    title: '기말 발표 연습', description: '발표 순서와 역할을 나눕니다.',
    kind: 'TEAM_MEETING', state: 'RECRUITING', days: [14, 16], hours: [9, 18], durationMin: 60, deadlineDay: 13,
    availability: {
      testleader01: [[14, 10, 13], [15, 14, 17]],
      testmember01: [[14, 11, 14], [16, 9, 12]],
      testmember02: [[14, 11, 12.5], [15, 15, 18]],
    },
  },
  {
    title: '랩미팅 날짜', description: '각자 진행 상황을 공유합니다.',
    kind: 'REGULAR', state: 'CLOSED', days: [7, 8], hours: [10, 18], durationMin: 90, deadlineDay: -1,
    availability: {
      testleader01: [[7, 13, 16], [8, 10, 12]],
      testmember01: [[7, 14, 17]],
      testmember02: [[7, 13.5, 15.5], [8, 10, 13]],
      testmember03: [[8, 15, 18]],
    },
  },
  {
    title: '종강 기념 회식 날짜', description: '점심을 먹으며 남은 일정을 정합니다.',
    kind: 'CASUAL', state: 'CONFIRMED', days: [5, 6], hours: [11, 20], durationMin: 60, deadlineDay: -1,
    availability: {
      testleader01: [[5, 17, 20]],
      testmember01: [[5, 18, 20], [6, 18, 20]],
      testmember02: [[5, 18, 19.5]],
      testmember03: [[5, 17.5, 19], [6, 17, 19]],
    },
    confirmed: [5, 18],
    meals: [['testmember01', '치킨'], ['testmember02', '샤브샤브'], ['testmember03', '쌀국수']],
  },
  {
    title: '팀플 회의 언제해', description: '온라인 공유로 대신합니다.',
    kind: 'OTHER', state: 'CANCELED', days: [3, 4], hours: [9, 18], durationMin: 60, deadlineDay: 2,
    availability: { testleader01: [[3, 10, 12]] },
  },
];

// Each comment is [username, text].
const posts = [
  ['testmember01', '자료조사 한거 클라우드에 올려놨음', '클라우드에 자료조사 올려놨으니까 확인바람 ㅇㅇ',
    [['testleader01', 'ㅇㅋㅇㅋ 알았음'], ['testmember02', '오 왜이렇게 빨리했대?']]],
  ['testleader01', '종강모임 저녁 뭐먹지?', '종강모임날 저녁 뭐먹을지 투표 ㄱㄱ',
    [['testmember01', '난 마이마이치킨먹을래'], ['testmember02', '치킨별론데... 난 샤브샤브땡긴다']]],
];

function insertMeeting(db, teamId, userIds, meeting, now) {
  const seoulDate = day => new Date(now + (9 + 24 * day) * hour).toISOString().slice(0, 10);
  const instant = (day, hours) =>
    new Date(Date.parse(`${seoulDate(day)}T00:00:00+09:00`) + hours * hour).toISOString();
  const leaderId = userIds.testleader01;

  const { id } = db.prepare(`
    INSERT INTO meetings (team_id, created_by, title, description, created_at, kind, state,
      date_start, date_end, day_start_min, day_end_min, duration_min, deadline_at, canceled_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `).get(teamId, leaderId, meeting.title, meeting.description, instant(-3, 10), meeting.kind, meeting.state,
    seoulDate(meeting.days[0]), seoulDate(meeting.days[1]), meeting.hours[0] * 60, meeting.hours[1] * 60,
    meeting.durationMin, instant(meeting.deadlineDay, 18),
    meeting.state === 'CANCELED' ? new Date(now).toISOString() : null);
  db.prepare('INSERT INTO meal_decisions (meeting_id) VALUES (?)').run(id);

  const insertSlot = db.prepare(
    'INSERT INTO availability (team_id, meeting_id, user_id, slot_start) VALUES (?, ?, ?, ?)',
  );
  const insertResponse = db.prepare('INSERT INTO time_responses (team_id, meeting_id, user_id) VALUES (?, ?, ?)');
  for (const [username, ranges] of Object.entries(meeting.availability)) {
    insertResponse.run(teamId, id, userIds[username]);
    for (const [day, from, to] of ranges) {
      for (let time = from; time < to; time += 0.5) insertSlot.run(teamId, id, userIds[username], instant(day, time));
    }
  }

  if (meeting.confirmed) {
    db.prepare('INSERT INTO time_results (team_id, meeting_id, start_at, finalized_by) VALUES (?, ?, ?, ?)')
      .run(teamId, id, instant(...meeting.confirmed), leaderId);
  }
  for (const [username, name] of meeting.meals ?? []) {
    db.prepare('INSERT INTO meal_candidates (meeting_id, submitted_by, name) VALUES (?, ?, ?)')
      .run(id, userIds[username], name);
  }
}

function insertPosts(db, teamId, userIds) {
  for (const [author, title, body, comments] of posts) {
    const post = db.prepare('INSERT INTO posts (team_id, author_id, title, body) VALUES (?, ?, ?, ?) RETURNING id')
      .get(teamId, userIds[author], title, body);
    for (const [username, text] of comments) {
      db.prepare('INSERT INTO comments (team_id, post_id, author_id, body) VALUES (?, ?, ?, ?)')
        .run(teamId, post.id, userIds[username], text);
    }
  }
}

// Returns false without changing anything when the demo team already exists.
export function seedDb(db, { password } = {}) {
  if (!password) {
    throw new Error('SEED_PASSWORD 환경변수에 예시 계정의 비밀번호를 설정해 주세요.');
  }
  if (!signupRules.password.pattern.test(password)) {
    throw new Error(`SEED_PASSWORD를 확인해 주세요. ${signupRules.password.message}`);
  }
  const accounts = users.map((user) => {
    const salt = randomBytes(16).toString('hex');
    return { ...user, salt, hash: scryptSync(password, salt, 64, scryptOptions).toString('hex') };
  });

  return withWriteTransaction(db, () => {
    // Removed members keep their membership rows even when the invite code rotates.
    const members = users.filter(user => user.role).map(user => user.username);
    if (db.prepare('SELECT 1 FROM teams WHERE invite_code = ?').get(inviteCode) || db.prepare(`
      SELECT team_id FROM team_members JOIN users ON users.id = user_id JOIN teams ON teams.id = team_id
      WHERE username IN (SELECT value FROM json_each(?)) AND teams.name = ?
      GROUP BY team_id HAVING count(*) = ? AND max(username = ? AND team_members.role = 'LEADER')
    `).get(JSON.stringify(members), teamName, members.length, users.find(user => user.role === 'LEADER').username)) return false;

    const team = db.prepare('INSERT INTO teams (name, invite_code) VALUES (?, ?) RETURNING id')
      .get(teamName, inviteCode);
    const userIds = {};
    for (const { username, displayName, role, salt, hash } of accounts) {
      const user = db.prepare(`
        INSERT INTO users (username, display_name, password_salt, password_hash)
        VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING RETURNING id
      `).get(username, displayName, salt, hash);
      // Never add an account that someone else registered to the demo team.
      if (!user) throw new Error(`예시 계정 아이디가 이미 사용 중입니다: ${username}`);
      userIds[username] = user.id;
      if (role) {
        db.prepare('INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, ?)').run(team.id, user.id, role);
      }
    }
    const now = Date.now();
    for (const meeting of meetings) insertMeeting(db, team.id, userIds, meeting, now);
    insertPosts(db, team.id, userIds);
    return true;
  });
}

if (import.meta.main) {
  const db = openDb();
  try {
    console.log(seedDb(db, { password: process.env.SEED_PASSWORD })
      ? `예시 데이터 준비 완료. 계정: ${users.map(user => user.username).join(', ')}`
      : '예시 데이터가 이미 있어 변경하지 않았습니다.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
