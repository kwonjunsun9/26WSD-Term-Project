import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { withWriteTransaction } from './db.js';
import { ApiError, readJson, resourceId, textField } from './http.js';
import { isParticipant, listParticipants, participantIds, readParticipantIds, saveParticipants } from './participants.js';
import { createMealRouter } from './meal.js';
import { createTimeRouter, currentState, meetingKind, meetingSchedule, pickedDates, responseDeadline } from './time.js';
import { createBoardRouter } from './board.js';

const teamFields = 'teams.id, teams.name, team_members.role, teams.invite_code AS inviteCode';
const meetingFields = 'id, team_id AS teamId, created_by AS createdBy, title, description, created_at AS createdAt';

const currentMembers = 'SELECT user_id FROM team_members WHERE team_id = meetings.team_id AND removed_at IS NULL';
// Members who answered, including those without any available slot.
const respondents = `
  ${currentMembers} AND (
    user_id IN (SELECT user_id FROM time_responses WHERE meeting_id = meetings.id)
    OR user_id IN (SELECT user_id FROM availability WHERE meeting_id = meetings.id))
`;
const participants = 'SELECT user_id FROM meeting_participants WHERE meeting_id = meetings.id';
const summaryFields = `
  id, title, description, kind, timeless, state, date_mode AS dateMode, date_start AS dateStart, date_end AS dateEnd,
  day_start_min AS dayStartMin, day_end_min AS dayEndMin, duration_min AS durationMin,
  deadline_at AS deadlineAt, canceled_at AS canceledAt, created_at AS createdAt,
  (SELECT COUNT(*) FROM (${respondents})) AS responseCount,
  (SELECT COUNT(*) FROM (${currentMembers})
    WHERE (NOT EXISTS (${participants}) OR user_id IN (${participants}))) AS memberCount,
  ? IN (${respondents}) AS myResponded,
  (SELECT start_at FROM time_results WHERE meeting_id = meetings.id) AS confirmedStartAt
`;
// Child tables first, so that every foreign key stays valid during the deletion.
const meetingChildTables = [
  'meal_votes', 'meal_results', 'meal_candidates', 'meal_skips', 'meal_decisions',
  'availability', 'time_responses', 'time_results', 'meeting_dates', 'meeting_participants',
];
// Without 0, O, 1 and I, which are easy to mix up.
const inviteAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const inviteCodeLength = 6;
const duplicateWindowMs = 30_000;
// Six characters can be guessed, so each account may enter only a few wrong codes.
const wrongCodeLimit = 10;
const wrongCodeWindowMs = 60_000;

function meetingSummary(db, row) {
  return {
    ...row, state: currentState(row), myResponded: row.myResponded === 1, timeless: row.timeless === 1,
    dates: row.dateMode === 'PICK' ? pickedDates(db, row.id) : null,
  };
}

function normalizedName(name) {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

// Catches a repeated submission of the same form, not a later meeting with the same title.
function rejectDuplicateMeeting(db, teamId, userId, title, schedule, chosen) {
  const recent = db.prepare(`
    SELECT id, title, created_by AS creator, deadline_at AS deadlineAt, date_start AS dateStart, date_end AS dateEnd
    FROM meetings
    WHERE team_id = ? AND created_at >= ? AND kind IS ? AND timeless = ? AND date_mode = ?
      AND day_start_min = ? AND day_end_min = ? AND duration_min = ?
  `).all(teamId, new Date(Date.now() - duplicateWindowMs).toISOString(), schedule.kind, Number(schedule.timeless), schedule.dateMode,
    schedule.dayStartMin, schedule.dayEndMin, schedule.durationMin);
  // A title-only retry generates a new deadline and date from the request time, which may cross midnight.
  const matchesRequest = ({ creator, deadlineAt, dateStart, dateEnd }) => schedule.autoDeadline
    ? creator === userId && Math.abs(Date.parse(deadlineAt) - Date.parse(schedule.deadlineAt)) <= duplicateWindowMs
    : deadlineAt === schedule.deadlineAt && dateStart === schedule.dateStart && dateEnd === schedule.dateEnd;
  if (recent.some(meeting => matchesRequest(meeting) && normalizedName(meeting.title) === normalizedName(title)
      && participantIds(db, meeting.id).join() === chosen.join()
      && (schedule.dateMode !== 'PICK' || pickedDates(db, meeting.id).join() === schedule.dates.join()))) {
    throw new ApiError(409, 'DUPLICATE_MEETING', '방금 같은 약속을 만들었습니다. 약속 목록을 확인해 주세요.');
  }
}

function deleteMeeting(db, meetingId) {
  for (const table of meetingChildTables) db.prepare(`DELETE FROM ${table} WHERE meeting_id = ?`).run(meetingId);
  db.prepare('DELETE FROM meetings WHERE id = ?').run(meetingId);
}

function teamMembers(db, teamId) {
  return db.prepare(`
    SELECT users.id, users.display_name AS displayName, team_members.role FROM team_members
    JOIN users ON users.id = team_members.user_id WHERE team_id = ? AND removed_at IS NULL
    ORDER BY team_members.role = 'LEADER' DESC, users.id
  `).all(teamId);
}

// Tries new codes until `save` accepts one. It returns nothing for a code that is in use.
function withNewInviteCode(save) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const saved = save(Array.from({ length: inviteCodeLength }, () => inviteAlphabet[randomInt(inviteAlphabet.length)]).join(''));
    if (saved) return saved;
  }
  throw new ApiError(503, 'INVITE_CODE_UNAVAILABLE', '초대 코드를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
}

function memberRole(db, teamId, userId) {
  return db.prepare('SELECT role FROM team_members WHERE team_id = ? AND user_id = ? AND removed_at IS NULL')
    .get(teamId, userId)?.role;
}

// Ends the membership. Posts, meetings and decided results stay. Answers to open meetings are deleted,
// so that they do not come back when the member joins again.
function endMembership(db, teamId, userId) {
  db.prepare('UPDATE team_members SET removed_at = ? WHERE team_id = ? AND user_id = ?')
    .run(new Date().toISOString(), teamId, userId);
  for (const table of ['availability', 'time_responses']) {
    db.prepare(`
      DELETE FROM ${table} WHERE user_id = ? AND meeting_id IN (
        SELECT id FROM meetings WHERE team_id = ? AND state IN ('RECRUITING', 'CLOSED'))
    `).run(userId, teamId);
  }
  const meetingsIn = `meeting_id IN (
    SELECT meeting_id FROM meal_decisions JOIN meetings ON meetings.id = meeting_id WHERE team_id = ? AND meal_decisions.state = ?)`;
  db.prepare(`DELETE FROM meal_candidates WHERE submitted_by = ? AND ${meetingsIn}`).run(userId, teamId, 'COLLECTING');
  db.prepare(`DELETE FROM meal_skips WHERE user_id = ? AND ${meetingsIn}`).run(userId, teamId, 'COLLECTING');
  db.prepare(`DELETE FROM meal_votes WHERE user_id = ? AND ${meetingsIn}`).run(userId, teamId, 'VOTING');
}

function removeMember(db, teamId, userId) {
  const role = memberRole(db, teamId, userId);
  if (!role) throw new ApiError(404, 'MEMBER_NOT_FOUND', '이미 팀에 없는 팀원입니다.');
  if (role === 'LEADER') throw new ApiError(409, 'LEADER_NOT_REMOVABLE', '팀장은 내보낼 수 없습니다.');
  endMembership(db, teamId, userId);
  // The removed member knows the old code.
  withNewInviteCode(code => db.prepare('UPDATE OR IGNORE teams SET invite_code = :code WHERE id = :teamId AND invite_code <> :code')
    .run({ code, teamId }).changes);
}

export function requireTeamMembership(db, teamId, userId) {
  const team = db.prepare(`
    SELECT ${teamFields} FROM teams
    LEFT JOIN team_members ON team_members.team_id = teams.id AND team_members.user_id = ?
      AND team_members.removed_at IS NULL
    WHERE teams.id = ?
  `).get(userId, teamId);
  if (!team) throw new ApiError(404, 'TEAM_NOT_FOUND', '팀을 찾을 수 없습니다.');
  if (!team.role) throw new ApiError(403, 'TEAM_FORBIDDEN', '이 팀에 소속된 사용자만 접근할 수 있습니다.');
  return team;
}

function requireLeader(message) {
  return (req, _res, next) => {
    if (req.team.role !== 'LEADER') throw new ApiError(403, 'LEADER_REQUIRED', message);
    next();
  };
}

// The leader manages every meeting of the team, and a member the ones that member created.
function canManage(req) {
  return req.team.role === 'LEADER' || req.meeting.createdBy === req.user.id;
}

function requireManager(message) {
  return (req, _res, next) => {
    if (!canManage(req)) throw new ApiError(403, 'MEETING_MANAGER_REQUIRED', message);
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
    if (!meeting) throw new ApiError(404, 'MEETING_NOT_FOUND', '약속을 찾을 수 없습니다.');
    req.meeting = meeting;
    next();
  });

  router.get('/', (req, res) => {
    const teams = db.prepare(`
      SELECT ${teamFields} FROM team_members JOIN teams ON teams.id = team_members.team_id
      WHERE team_members.user_id = ? AND team_members.removed_at IS NULL ORDER BY teams.id DESC
    `).all(req.user.id);
    res.json({ teams });
  });

  router.post('/', readJson, (req, res) => {
    const name = textField(req.body?.name, '팀 이름', 12);
    const team = withWriteTransaction(db, () => {
      const insertTeam = db.prepare(`
        INSERT INTO teams (name, invite_code) VALUES (?, ?) ON CONFLICT(invite_code) DO NOTHING
        RETURNING id, name, invite_code AS inviteCode
      `);
      const team = withNewInviteCode(code => insertTeam.get(name, code));
      db.prepare("INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'LEADER')").run(team.id, req.user.id);
      return { ...team, role: 'LEADER' };
    });
    res.status(201).json({ team });
  });

  // Kept in memory: a restart only forgets the attempts of the last minute.
  const wrongCodes = new Map();

  router.post('/join', readJson, (req, res) => {
    const inviteCode = textField(req.body?.inviteCode, '초대 코드', 128);
    const now = Date.now();
    const attempts = (wrongCodes.get(req.user.id) ?? []).filter(time => time > now - wrongCodeWindowMs);
    if (attempts.length >= wrongCodeLimit) {
      throw new ApiError(429, 'TOO_MANY_ATTEMPTS', '초대 코드를 여러 번 잘못 입력했습니다. 1분 뒤에 다시 시도해 주세요.');
    }
    const team = withWriteTransaction(db, () => {
      const team = db.prepare('SELECT id, name, invite_code AS inviteCode FROM teams WHERE invite_code = ?').get(inviteCode);
      if (!team) {
        wrongCodes.set(req.user.id, [...attempts, now]);
        throw new ApiError(404, 'INVITE_NOT_FOUND', '초대 코드에 해당하는 팀을 찾을 수 없습니다.');
      }
      const { changes } = db.prepare(`
        INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'MEMBER')
        ON CONFLICT(team_id, user_id) DO UPDATE SET removed_at = NULL WHERE removed_at IS NOT NULL
      `).run(team.id, req.user.id);
      if (changes === 0) throw new ApiError(409, 'ALREADY_JOINED', '이미 가입한 팀입니다.');
      return { ...team, role: 'MEMBER' };
    });
    res.status(201).json({ team });
  });

  router.get('/:teamId', (req, res) => {
    const meetings = db.prepare(`
      SELECT ${summaryFields} FROM meetings WHERE team_id = ? ORDER BY id DESC
    `).all(req.user.id, req.team.id);
    const members = teamMembers(db, req.team.id);
    res.json({
      team: { ...req.team, memberCount: members.length }, members,
      meetings: meetings.map(row => ({
        ...meetingSummary(db, row), participating: isParticipant(db, row.id, req.user.id),
      })),
    });
  });

  router.patch('/:teamId', requireLeader('팀장만 팀 정보를 수정할 수 있습니다.'), readJson, (req, res) => {
    const name = textField(req.body?.name, '팀 이름', 12);
    db.prepare('UPDATE teams SET name = ? WHERE id = ?').run(name, req.team.id);
    res.status(204).end();
  });

  // Removes the team with its meetings in any state, posts and memberships. User accounts stay.
  router.delete('/:teamId', requireLeader('팀장만 팀을 삭제할 수 있습니다.'), (req, res) => {
    withWriteTransaction(db, () => {
      const meetings = db.prepare('SELECT id FROM meetings WHERE team_id = ?').all(req.team.id);
      for (const { id } of meetings) deleteMeeting(db, id);
      for (const table of ['comments', 'posts', 'team_members']) {
        db.prepare(`DELETE FROM ${table} WHERE team_id = ?`).run(req.team.id);
      }
      db.prepare('DELETE FROM teams WHERE id = ?').run(req.team.id);
    });
    res.status(204).end();
  });

  router.delete('/:teamId/members/:userId', requireLeader('팀장만 팀원을 내보낼 수 있습니다.'), (req, res) => {
    withWriteTransaction(db, () => removeMember(db, req.team.id, resourceId(req.params.userId)));
    res.status(204).end();
  });

  // The invite code stays: the member left on their own and may be invited again.
  router.post('/:teamId/leave', (req, res) => {
    withWriteTransaction(db, () => {
      const role = memberRole(db, req.team.id, req.user.id);
      if (!role) throw new ApiError(403, 'TEAM_FORBIDDEN', '이 팀에 소속된 사용자만 접근할 수 있습니다.');
      if (role === 'LEADER') {
        throw new ApiError(409, 'LEADER_CANNOT_LEAVE', '팀장은 팀을 나갈 수 없습니다. 팀장을 넘기거나 팀을 삭제해 주세요.');
      }
      endMembership(db, req.team.id, req.user.id);
    });
    res.status(204).end();
  });

  router.post('/:teamId/leader', requireLeader('팀장만 팀장을 넘길 수 있습니다.'), readJson, (req, res) => {
    const userId = resourceId(req.body?.userId);
    withWriteTransaction(db, () => {
      if (memberRole(db, req.team.id, req.user.id) !== 'LEADER') {
        throw new ApiError(403, 'LEADER_REQUIRED', '팀장만 팀장을 넘길 수 있습니다.');
      }
      if (userId === req.user.id) throw new ApiError(409, 'ALREADY_LEADER', '이미 팀장입니다.');
      if (!memberRole(db, req.team.id, userId)) {
        throw new ApiError(404, 'MEMBER_NOT_FOUND', '팀에 있는 팀원에게만 팀장을 넘길 수 있습니다.');
      }
      // Demoted first, so that the team never has two leaders.
      const setRole = db.prepare('UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?');
      setRole.run('MEMBER', req.team.id, req.user.id);
      setRole.run('LEADER', req.team.id, userId);
    });
    res.status(204).end();
  });

  router.post('/:teamId/meetings', readJson, (req, res) => {
    const title = textField(req.body?.title, '약속 제목', 16);
    const description = textField(req.body?.description, '약속 설명', 2000, { optional: true });
    const meeting = withWriteTransaction(db, () => {
      const schedule = meetingSchedule(req.body);
      const chosen = readParticipantIds(req.body.participantIds, teamMembers(db, req.team.id));
      rejectDuplicateMeeting(db, req.team.id, req.user.id, title, schedule, chosen);
      const meeting = db.prepare(`
        INSERT INTO meetings (team_id, created_by, title, description, kind, timeless, date_mode,
          date_start, date_end, day_start_min, day_end_min, duration_min, deadline_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING ${meetingFields}
      `).get(req.team.id, req.user.id, title, description, schedule.kind, Number(schedule.timeless), schedule.dateMode,
        schedule.dateStart, schedule.dateEnd, schedule.dayStartMin, schedule.dayEndMin,
        schedule.durationMin, schedule.deadlineAt);
      if (schedule.dateMode === 'PICK') {
        const insert = db.prepare('INSERT INTO meeting_dates (meeting_id, meeting_date) VALUES (?, ?)');
        for (const date of schedule.dates) insert.run(meeting.id, date);
      }
      saveParticipants(db, meeting, chosen);
      db.prepare('INSERT INTO meal_decisions (meeting_id) VALUES (?)').run(meeting.id);
      return meeting;
    });
    res.status(201).json({ meeting });
  });

  router.get('/:teamId/meetings/:meetingId', (req, res) => {
    const summary = db.prepare(`SELECT ${summaryFields} FROM meetings WHERE id = ?`).get(req.user.id, req.meeting.id);
    res.json({
      meeting: { ...req.meeting, ...meetingSummary(db, summary) },
      role: req.team.role,
      canManage: canManage(req),
      members: listParticipants(db, req.meeting),
    });
  });

  // Dates and times stay as they are, because the saved answers refer to them.
  router.patch('/:teamId/meetings/:meetingId', requireManager('팀장이나 약속을 만든 팀원만 수정할 수 있습니다.'), readJson, (req, res) => {
    const title = textField(req.body?.title, '약속 제목', 16);
    withWriteTransaction(db, () => {
      const row = db.prepare(`SELECT ${summaryFields} FROM meetings WHERE id = ?`).get(req.user.id, req.meeting.id);
      if (!row) throw new ApiError(404, 'MEETING_NOT_FOUND', '약속을 찾을 수 없습니다.');
      const { state, dateEnd } = meetingSummary(db, row);
      if (state === 'CANCELED') throw new ApiError(409, 'MEETING_STATE_CONFLICT', '취소된 약속은 수정할 수 없습니다.');
      if (req.body.deadlineAt !== undefined) {
        if (state !== 'RECRUITING') {
          throw new ApiError(409, 'MEETING_STATE_CONFLICT', '응답을 모집하는 동안에만 마감 시간을 바꿀 수 있습니다.');
        }
        db.prepare('UPDATE meetings SET deadline_at = ? WHERE id = ?')
          .run(responseDeadline(req.body.deadlineAt, dateEnd), req.meeting.id);
      }
      const kind = req.body.kind === undefined ? row.kind : meetingKind(req.body.kind);
      db.prepare('UPDATE meetings SET title = ?, kind = ? WHERE id = ?').run(title, kind, req.meeting.id);
    });
    res.status(204).end();
  });

  router.delete('/:teamId/meetings/:meetingId', requireManager('팀장이나 약속을 만든 팀원만 삭제할 수 있습니다.'), (req, res) => {
    withWriteTransaction(db, () => {
      const meeting = db.prepare('SELECT state FROM meetings WHERE id = ?').get(req.meeting.id);
      if (!meeting) throw new ApiError(404, 'MEETING_NOT_FOUND', '약속을 찾을 수 없습니다.');
      if (!['CONFIRMED', 'CANCELED'].includes(meeting.state)) {
        throw new ApiError(409, 'MEETING_STATE_CONFLICT', '확정되거나 취소된 약속만 삭제할 수 있습니다.');
      }
      deleteMeeting(db, req.meeting.id);
    });
    res.status(204).end();
  });

  router.use('/:teamId/meetings/:meetingId/meal',
    createMealRouter(db, requireManager('팀장이나 약속을 만든 팀원만 식사 메뉴 결정 절차를 진행할 수 있습니다.')));

  router.use('/:teamId/meetings/:meetingId/time',
    createTimeRouter(db, requireManager('팀장이나 약속을 만든 팀원만 마감, 확정 또는 취소할 수 있습니다.')));
  router.use('/:teamId/posts', createBoardRouter(db));
  return router;
}
