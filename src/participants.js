import { ApiError } from './http.js';

// A meeting without chosen participants is for every member of the team.
export function listParticipants(db, { id, teamId }) {
  return db.prepare(`
    SELECT users.id, users.display_name AS displayName, team_members.role FROM team_members
    JOIN users ON users.id = team_members.user_id
    WHERE team_id = :teamId AND removed_at IS NULL AND (
      NOT EXISTS (SELECT 1 FROM meeting_participants WHERE meeting_id = :id)
      OR users.id IN (SELECT user_id FROM meeting_participants WHERE meeting_id = :id))
    ORDER BY team_members.role = 'LEADER' DESC, users.id
  `).all({ id, teamId });
}

export function isParticipant(db, meetingId, userId) {
  const chosen = participantIds(db, meetingId);
  return !chosen.length || chosen.includes(userId);
}

// Returns the chosen members in a fixed order, or an empty list for the whole team.
export function readParticipantIds(value, members) {
  if (value === undefined) return [];
  const ids = new Set(members.map((member) => member.id));
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length || !value.every((id) => ids.has(id))) {
    throw new ApiError(400, 'INVALID_INPUT', '참여할 팀원을 한 명 이상 선택해 주세요.');
  }
  return value.toSorted((a, b) => a - b);
}

export function participantIds(db, meetingId) {
  return db.prepare('SELECT user_id FROM meeting_participants WHERE meeting_id = ? ORDER BY user_id')
    .all(meetingId).map((row) => row.user_id);
}

export function saveParticipants(db, { id, teamId }, userIds) {
  const insert = db.prepare('INSERT INTO meeting_participants (team_id, meeting_id, user_id) VALUES (?, ?, ?)');
  for (const userId of userIds) insert.run(teamId, id, userId);
}
