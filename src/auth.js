import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router } from 'express';
import { signupRules } from '../public/signup-rules.js';
import { withWriteTransaction } from './db.js';
import { ApiError, readJson } from './http.js';

const deriveKey = promisify(scrypt);
const scryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummySalt = randomBytes(16).toString('hex');
const dummyHash = Buffer.alloc(64);
const cookieName = 'what_to_eat_session';
const cookiePattern = new RegExp(`(?:^|;\\s*)${cookieName}=([A-Za-z0-9_-]{43})(?:;|$)`);
const sessionDuration = 7 * 24 * 60 * 60 * 1000;

function loginCredentials(body) {
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const password = body?.password;
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
    throw new ApiError(400, 'INVALID_INPUT', '아이디는 영문, 숫자, 점, 밑줄, 하이픈으로 3~32자를 입력해 주세요.');
  }
  if (typeof password !== 'string' || password.length < signupRules.password.minLength || password.length > 128) {
    throw new ApiError(400, 'INVALID_INPUT', '아이디 또는 비밀번호를 확인해 주세요.');
  }
  return { username, password };
}

function accountField(body, name) {
  const rule = signupRules[name];
  // The same Hangul can be typed as whole syllables or as separate letters.
  const value = typeof body?.[name] === 'string' ? body[name].normalize('NFC') : undefined;
  if (value === undefined || rule.pattern.exec(value)?.[0] !== value) {
    throw new ApiError(400, 'INVALID_INPUT', rule.message);
  }
  return value;
}

function registrationFields(body) {
  return Object.fromEntries(Object.keys(signupRules).map((name) => [name, accountField(body, name)]));
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function requestTokenHash(req) {
  const cookie = req.get('cookie') ?? '';
  const match = cookie.match(cookiePattern);
  return match ? tokenHash(match[1]) : undefined;
}

export function createAuth(db, { secureCookie }) {
  const router = Router();
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: secureCookie, path: '/' };
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const getSessionUser = db.prepare(`
    SELECT users.id, users.username, users.display_name AS displayName
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `);

  function requireUser(req, _res, next) {
    const hash = requestTokenHash(req);
    const user = hash && getSessionUser.get(hash, new Date().toISOString());
    if (!user) throw new ApiError(401, 'AUTH_REQUIRED', '로그인해 주세요.');
    req.user = user;
    req.sessionHash = hash;
    next();
  }

  function saveSession(req, userId) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const previousHash = requestTokenHash(req);
    if (previousHash) deleteSession.run(previousHash);
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date(now).toISOString());
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(tokenHash(token), userId, new Date(now + sessionDuration).toISOString());
    return token;
  }

  // Teams show only nicknames, so two accounts never share one. Upper and lower case count as the same.
  function nicknameTaken(displayName, userId) {
    return Boolean(db.prepare('SELECT 1 FROM users WHERE display_name = ? COLLATE NOCASE AND id <> ?').get(displayName, userId));
  }

  function requireFreeNickname(displayName, userId) {
    if (nicknameTaken(displayName, userId)) throw new ApiError(409, 'NICKNAME_TAKEN', '이미 사용 중인 닉네임입니다.');
  }

  // Only a hint before saving: the name is checked again when it is saved. The own name counts as free.
  router.get('/auth/nickname', (req, res) => {
    const displayName = accountField(req.query, 'displayName');
    const hash = requestTokenHash(req);
    const user = hash && getSessionUser.get(hash, new Date().toISOString());
    res.json({ available: !nicknameTaken(displayName, user?.id ?? 0) });
  });

  router.post('/auth/register', readJson, async (req, res) => {
    const { username, password, displayName } = registrationFields(req.body);
    const salt = randomBytes(16).toString('hex');
    const hash = await deriveKey(password, salt, 64, scryptOptions);

    const { user, token } = withWriteTransaction(db, () => {
      const user = db.prepare(`
        INSERT INTO users (username, display_name, password_salt, password_hash)
        VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING
        RETURNING id, username, display_name AS displayName
      `).get(username, displayName, salt, hash.toString('hex'));
      if (!user) throw new ApiError(409, 'USERNAME_TAKEN', '이미 사용 중인 아이디입니다.');
      requireFreeNickname(displayName, user.id);
      return { user, token: saveSession(req, user.id) };
    });

    res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionDuration });
    res.status(201).json({ user });
  });

  router.post('/auth/login', readJson, async (req, res) => {
    const { username, password } = loginCredentials(req.body);
    const account = db.prepare(`
      SELECT id, username, display_name AS displayName, password_salt AS salt, password_hash AS hash
      FROM users WHERE username = ?
    `).get(username);
    const derived = await deriveKey(password, account?.salt ?? dummySalt, 64, scryptOptions);
    const stored = account ? Buffer.from(account.hash, 'hex') : dummyHash;
    const matches = stored.length === derived.length && timingSafeEqual(stored, derived);
    if (!account || !matches) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', '아이디 또는 비밀번호를 확인해 주세요.');
    }

    const user = { id: account.id, username: account.username, displayName: account.displayName };
    const token = withWriteTransaction(db, () => saveSession(req, user.id));
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionDuration });
    res.json({ user });
  });

  router.post('/auth/logout', requireUser, (req, res) => {
    deleteSession.run(req.sessionHash);
    res.clearCookie(cookieName, cookieOptions).status(204).end();
  });

  router.get('/me', requireUser, (req, res) => res.json({ user: req.user }));

  router.patch('/me', requireUser, readJson, (req, res) => {
    const displayName = accountField(req.body, 'displayName');
    withWriteTransaction(db, () => {
      requireFreeNickname(displayName, req.user.id);
      db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, req.user.id);
    });
    res.json({ user: { ...req.user, displayName } });
  });

  return { router, requireUser };
}
