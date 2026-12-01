import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { withWriteTransaction } from './db.js';
import { ApiError, readJson, resourceId, textField } from './http.js';
import { createMealRouter } from './meal.js';

const teamFields = `
  teams.id, teams.name, team_members.role,
  CASE WHEN team_members.role = 'LEADER' THEN teams.invite_code END AS inviteCode
`;
const meetingFields = 'id, team_id AS teamId, created_by AS createdBy, title, description, created_at AS createdAt';

function visibleTeam({ id, name, role, inviteCode }) {
  return role === 'LEADER' ? { id, name, role, inviteCode } : { id, name, role };
}

export function requireTeamMembership(db, teamId, userId) {
  const team = db.prepare(`
    SELECT ${teamFields} FROM teams
    LEFT JOIN team_members ON team_members.team_id = teams.id AND team_members.user_id = ?
    WHERE teams.id = ?
  `).get(userId, teamId);
  if (!team) throw new ApiError(404, 'TEAM_NOT_FOUND', '팀을 찾을 수 없습니다.');
  if (!team.role) throw new ApiError(403, 'TEAM_FORBIDDEN', '이 팀에 소속된 사용자만 접근할 수 있습니다.');
  return visibleTeam(team);
}

function requireLeader(message) {
  return (req, _res, next) => {
    if (req.team.role !== 'LEADER') throw new ApiError(403, 'LEADER_REQUIRED', message);
    next();
  };
}

export function createTeamsRouter(db, requireUser) {
  const router = Router();
  router.use(requireUser);
  router.param('teamId', (req, _res, next, value) => {
    req.team = requireTeamMembership(db, resourceId(value), req.user.id);
    next();
  });
  router.param('meetingId', (req, _res, next, value) => {
    const meeting = db.prepare(`
      SELECT ${meetingFields} FROM meetings WHERE team_id = ? AND id = ?
    `).get(req.team.id, resourceId(value));
    if (!meeting) throw new ApiError(404, 'MEETING_NOT_FOUND', '회의를 찾을 수 없습니다.');
    req.meeting = meeting;
    next();
  });

  router.get('/', (req, res) => {
    const teams = db.prepare(`
      SELECT ${teamFields} FROM team_members JOIN teams ON teams.id = team_members.team_id
      WHERE team_members.user_id = ? ORDER BY teams.id DESC
    `).all(req.user.id);
    res.json({ teams: teams.map(visibleTeam) });
  });

  router.post('/', readJson, (req, res) => {
    const name = textField(req.body?.name, '팀 이름', 80);
    const team = withWriteTransaction(db, () => {
      const insertTeam = db.prepare(`
        INSERT INTO teams (name, invite_code) VALUES (?, ?) ON CONFLICT(invite_code) DO NOTHING
        RETURNING id, name, invite_code AS inviteCode
      `);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const inviteCode = randomBytes(12).toString('hex').toUpperCase();
        const team = insertTeam.get(name, inviteCode);
        if (!team) continue;
        db.prepare("INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'LEADER')")
          .run(team.id, req.user.id);
        return { ...team, role: 'LEADER' };
      }
      throw new ApiError(503, 'INVITE_CODE_UNAVAILABLE', '초대 코드를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
    });
    res.status(201).json({ team });
  });

  router.post('/join', readJson, (req, res) => {
    const inviteCode = textField(req.body?.inviteCode, '초대 코드', 128);
    const team = withWriteTransaction(db, () => {
      const team = db.prepare('SELECT id, name FROM teams WHERE invite_code = ?').get(inviteCode);
      if (!team) throw new ApiError(404, 'INVITE_NOT_FOUND', '초대 코드에 해당하는 팀을 찾을 수 없습니다.');
      const { changes } = db.prepare(`
        INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'MEMBER')
        ON CONFLICT(team_id, user_id) DO NOTHING
      `).run(team.id, req.user.id);
      if (changes === 0) throw new ApiError(409, 'ALREADY_JOINED', '이미 가입한 팀입니다.');
      return { ...team, role: 'MEMBER' };
    });
    res.status(201).json({ team });
  });

  router.get('/:teamId', (req, res) => {
    const meetings = db.prepare(`
      SELECT id, title, created_at AS createdAt FROM meetings WHERE team_id = ? ORDER BY id DESC
    `).all(req.team.id);
    res.json({ team: req.team, meetings });
  });

  router.post('/:teamId/meetings', requireLeader('팀장만 회의를 만들 수 있습니다.'), readJson, (req, res) => {
    const title = textField(req.body?.title, '회의 제목', 100);
    const description = textField(req.body?.description, '회의 설명', 2000, { optional: true });
    const meeting = withWriteTransaction(db, () => {
      const meeting = db.prepare(`
        INSERT INTO meetings (team_id, created_by, title, description) VALUES (?, ?, ?, ?)
        RETURNING ${meetingFields}
      `).get(req.team.id, req.user.id, title, description);
      db.prepare('INSERT INTO meal_decisions (meeting_id) VALUES (?)').run(meeting.id);
      return meeting;
    });
    res.status(201).json({ meeting });
  });

  router.get('/:teamId/meetings/:meetingId', (req, res) => {
    res.json({ meeting: req.meeting });
  });

  router.use('/:teamId/meetings/:meetingId/meal',
    createMealRouter(db, requireLeader('팀장만 식사 메뉴 결정 절차를 진행할 수 있습니다.')));

  return router;
}
