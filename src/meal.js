import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { withReadTransaction, withWriteTransaction } from './db.js';
import { ApiError, readJson, resourceId, textField } from './http.js';
import { isParticipant } from './participants.js';

const defaultMeals = [
  '비빔밥', '제육볶음', '김치찌개', '순두부찌개', '국밥', '돈가스',
  '짜장면', '쌀국수', '초밥', '파스타', '햄버거', '카레',
];

const slotMs = 30 * 60 * 1000;

function requireActive(db, meetingId) {
  if (db.prepare('SELECT state FROM meetings WHERE id = ?').get(meetingId)?.state === 'CANCELED') {
    throw new ApiError(409, 'MEETING_CANCELED', '취소된 약속에서는 식사 메뉴를 정할 수 없습니다.');
  }
}

// Before the confirmation every participant may propose a menu. Afterwards only attendees may:
// members who are available in every 30-minute slot of the confirmed time.
function confirmedAttendees(db, meetingId) {
  const result = db.prepare(`
    SELECT r.start_at AS startAt, m.duration_min AS durationMin
    FROM time_results r JOIN meetings m ON m.id = r.meeting_id WHERE r.meeting_id = ?
  `).get(meetingId);
  if (!result) return null;
  const slots = result.durationMin / 30;
  const end = new Date(Date.parse(result.startAt) + slots * slotMs).toISOString();
  return db.prepare(`
    SELECT a.user_id FROM availability a JOIN team_members t ON t.team_id = a.team_id AND t.user_id = a.user_id
    WHERE a.meeting_id = ? AND t.removed_at IS NULL AND a.slot_start >= ? AND a.slot_start < ?
    GROUP BY a.user_id HAVING count(*) = ? ORDER BY a.user_id
  `).all(meetingId, result.startAt, end, slots).map(row => row.user_id);
}

function isAttendee(db, meetingId, userId, attendees = confirmedAttendees(db, meetingId)) {
  return isParticipant(db, meetingId, userId) && (!attendees || attendees.includes(userId));
}

function requireAttendee(db, meetingId, userId) {
  if (!isAttendee(db, meetingId, userId)) {
    throw new ApiError(403, 'MEAL_ATTENDEE_REQUIRED', '약속에 참여하는 팀원만 메뉴를 제안할 수 있습니다.');
  }
}

function mealState(db, meetingId) {
  return db.prepare('SELECT state FROM meal_decisions WHERE meeting_id = ?').get(meetingId).state;
}

function requireState(db, meetingId, expected) {
  if (mealState(db, meetingId) !== expected) {
    const message = {
      COLLECTING: '후보 접수가 이미 마감되었습니다.',
      CLOSED: '후보 접수 마감 직후에만 결정 방식을 선택할 수 있습니다.',
      VOTING: '투표가 진행 중일 때만 할 수 있습니다.',
      FINALIZED: '메뉴가 정해진 뒤에만 다시 돌릴 수 있습니다.',
    };
    throw new ApiError(409, 'MEAL_STATE_CONFLICT', message[expected]);
  }
}

function setState(db, meetingId, state) {
  db.prepare('UPDATE meal_decisions SET state = ? WHERE meeting_id = ?').run(state, meetingId);
}

function listCandidates(db, meetingId, attendees = confirmedAttendees(db, meetingId)) {
  return db.prepare(`
    SELECT c.id, c.name, c.submitted_by AS submittedBy, u.display_name AS submittedByName,
      (SELECT count(*) FROM meal_votes v WHERE v.meeting_id = c.meeting_id AND v.candidate_id = c.id) AS votes
    FROM meal_candidates c JOIN users u ON u.id = c.submitted_by
    WHERE c.meeting_id = ? ORDER BY votes DESC, c.id
  `).all(meetingId).filter(row => !attendees || attendees.includes(row.submittedBy));
}

function requireCandidate(db, meetingId, candidateId) {
  if (!db.prepare('SELECT 1 FROM meal_candidates WHERE meeting_id = ? AND id = ?').get(meetingId, candidateId)) {
    throw new ApiError(404, 'MEAL_CANDIDATE_NOT_FOUND', '이 회의의 메뉴 후보를 찾을 수 없습니다.');
  }
}

// A member has at most one menu per round. Changing or withdrawing it uses the candidate's own address.
function requireNoMenu(db, meetingId, userId) {
  const menu = db.prepare('SELECT 1 FROM meal_candidates WHERE meeting_id = ? AND submitted_by = ?').get(meetingId, userId);
  if (menu) throw new ApiError(409, 'MEAL_ALREADY_SUBMITTED', '이미 메뉴를 제출했습니다.');
}

function readMeal(db, meetingId, userId) {
  return withReadTransaction(db, () => {
    requireActive(db, meetingId);
    const state = mealState(db, meetingId);
    const attendees = confirmedAttendees(db, meetingId);
    const candidates = listCandidates(db, meetingId, attendees);
    const vote = db.prepare('SELECT candidate_id FROM meal_votes WHERE meeting_id = ? AND user_id = ?')
      .get(meetingId, userId);
    const skippedUserIds = db.prepare('SELECT user_id FROM meal_skips WHERE meeting_id = ? ORDER BY user_id')
      .all(meetingId).map((row) => row.user_id);
    const result = db.prepare(`
      SELECT r.candidate_id AS candidateId, c.name, r.method, r.finalized_at AS finalizedAt
      FROM meal_results r JOIN meal_candidates c ON c.meeting_id = r.meeting_id AND c.id = r.candidate_id
      WHERE r.meeting_id = ?
    `).get(meetingId);
    return {
      state, candidates, attendeeIds: attendees ?? undefined,
      skippedUserIds: skippedUserIds.filter(id => !attendees || attendees.includes(id)),
      canPropose: isAttendee(db, meetingId, userId, attendees),
      votedCandidateId: candidates.some(candidate => candidate.id === vote?.candidate_id) ? vote.candidate_id : null,
      result: result ?? null,
    };
  });
}

function saveResult(db, meetingId, candidateId, userId, method) {
  setState(db, meetingId, 'FINALIZED');
  db.prepare('INSERT INTO meal_results (meeting_id, candidate_id, finalized_by, method) VALUES (?, ?, ?, ?)')
    .run(meetingId, candidateId, userId, method);
}

export function createMealRouter(db, requireManager) {
  const router = Router();

  // Read the current state only after acquiring the database write lock.
  function write(expected, action) {
    return (req, res) => {
      const meetingId = req.meeting.id;
      const candidate = withWriteTransaction(db, () => {
        requireActive(db, meetingId);
        requireState(db, meetingId, expected);
        return action(req, meetingId);
      });
      if (candidate) return res.status(201).json({ candidate });
      return res.status(204).end();
    };
  }

  function drawRandom(req, meetingId) {
    const candidates = listCandidates(db, meetingId);
    if (!candidates.length) throw new ApiError(409, 'MEAL_CANDIDATES_REQUIRED', '참석자의 메뉴가 없습니다. 다시 접수해 주세요.');
    saveResult(db, meetingId, candidates[randomInt(candidates.length)].id, req.user.id, 'RANDOM');
  }

  router.get('/', (req, res) => {
    res.json({ role: req.team.role, meal: readMeal(db, req.meeting.id, req.user.id) });
  });

  router.post('/recommendation', (req, res) => {
    requireActive(db, req.meeting.id);
    requireState(db, req.meeting.id, 'COLLECTING');
    res.json({ name: defaultMeals[randomInt(defaultMeals.length)] });
  });

  // Members may propose the same menu. Each proposal is one slot of the roulette.
  router.post('/candidates', readJson, write('COLLECTING', (req, meetingId) => {
    requireAttendee(db, meetingId, req.user.id);
    const name = textField(req.body?.name, '메뉴 이름', 80);
    requireNoMenu(db, meetingId, req.user.id);
    // A member who answered without a menu may still propose one.
    db.prepare('DELETE FROM meal_skips WHERE meeting_id = ? AND user_id = ?').run(meetingId, req.user.id);
    return db.prepare(`
      INSERT INTO meal_candidates (meeting_id, submitted_by, name) VALUES (?, ?, ?)
      RETURNING id, name, submitted_by AS submittedBy
    `).get(meetingId, req.user.id, name);
  }));

  function ownCandidateId(req, meetingId) {
    const candidateId = resourceId(req.params.candidateId);
    requireCandidate(db, meetingId, candidateId);
    const own = db.prepare('SELECT 1 FROM meal_candidates WHERE id = ? AND submitted_by = ?').get(candidateId, req.user.id);
    if (!own) throw new ApiError(403, 'MEAL_OWNER_REQUIRED', '자신이 제출한 메뉴만 수정할 수 있습니다.');
    requireAttendee(db, meetingId, req.user.id);
    return candidateId;
  }

  // A submitted menu can be replaced until the leader closes the round.
  router.patch('/candidates/:candidateId', readJson, write('COLLECTING', (req, meetingId) => {
    const candidateId = ownCandidateId(req, meetingId);
    const name = textField(req.body?.name, '메뉴 이름', 80);
    db.prepare('UPDATE meal_candidates SET name = ? WHERE id = ?').run(name, candidateId);
  }));

  // Withdraws the menu and leaves the member answered without one.
  router.delete('/candidates/:candidateId', write('COLLECTING', (req, meetingId) => {
    db.prepare('DELETE FROM meal_candidates WHERE id = ?').run(ownCandidateId(req, meetingId));
    db.prepare('INSERT INTO meal_skips (meeting_id, user_id) VALUES (?, ?)').run(meetingId, req.user.id);
  }));

  router.post('/skip', write('COLLECTING', (req, meetingId) => {
    requireAttendee(db, meetingId, req.user.id);
    requireNoMenu(db, meetingId, req.user.id);
    db.prepare('INSERT INTO meal_skips (meeting_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(meetingId, req.user.id);
  }));

  router.post('/close', requireManager, write('COLLECTING', (_req, meetingId) => {
    if (!listCandidates(db, meetingId).length) {
      throw new ApiError(409, 'MEAL_CANDIDATES_REQUIRED', '후보가 한 개 이상 있어야 접수를 마감할 수 있습니다.');
    }
    setState(db, meetingId, 'CLOSED');
  }));

  router.post('/open-voting', requireManager, write('CLOSED', (_req, meetingId) => {
    setState(db, meetingId, 'VOTING');
  }));

  router.post('/votes', readJson, write('VOTING', (req, meetingId) => {
    if (!isParticipant(db, meetingId, req.user.id)) {
      throw new ApiError(403, 'MEAL_PARTICIPANT_REQUIRED', '약속에 참여하는 팀원만 투표할 수 있습니다.');
    }
    const candidateId = resourceId(req.body?.candidateId);
    const validIds = listCandidates(db, meetingId).map(candidate => candidate.id);
    if (!validIds.includes(candidateId)) {
      throw new ApiError(404, 'MEAL_CANDIDATE_NOT_FOUND', '이 회의의 메뉴 후보를 찾을 수 없습니다.');
    }
    // A vote for a menu that left the list with its absent proposer no longer counts.
    db.prepare(`DELETE FROM meal_votes WHERE meeting_id = ? AND user_id = ?
      AND candidate_id NOT IN (SELECT value FROM json_each(?))`).run(meetingId, req.user.id, JSON.stringify(validIds));
    const { changes } = db.prepare(`
      INSERT INTO meal_votes (meeting_id, user_id, candidate_id) VALUES (?, ?, ?)
      ON CONFLICT(meeting_id, user_id) DO NOTHING
    `).run(meetingId, req.user.id, candidateId);
    if (changes === 0) throw new ApiError(409, 'MEAL_ALREADY_VOTED', '이 회의에서 이미 투표했습니다.');
  }));

  router.post('/finalize-random', requireManager, write('CLOSED', drawRandom));

  // Draws again from the same candidates and replaces the earlier result.
  router.post('/reroll', requireManager, write('FINALIZED', (req, meetingId) => {
    if (db.prepare('SELECT method FROM meal_results WHERE meeting_id = ?').get(meetingId).method !== 'RANDOM') {
      throw new ApiError(409, 'MEAL_STATE_CONFLICT', '투표로 정한 메뉴는 다시 돌릴 수 없습니다.');
    }
    db.prepare('DELETE FROM meal_results WHERE meeting_id = ?').run(meetingId);
    drawRandom(req, meetingId);
  }));

  // Starts a new round: every answer and the result are removed. An open round can restart only
  // when it has no menu, because it cannot be closed either.
  router.post('/reopen', requireManager, (req, res) => {
    const meetingId = req.meeting.id;
    withWriteTransaction(db, () => {
      requireActive(db, meetingId);
      const { menus, skips } = db.prepare(`
        SELECT (SELECT count(*) FROM meal_candidates WHERE meeting_id = :id) AS menus,
          (SELECT count(*) FROM meal_skips WHERE meeting_id = :id) AS skips
      `).get({ id: meetingId });
      if (mealState(db, meetingId) === 'COLLECTING' && (menus || !skips)) {
        throw new ApiError(409, 'MEAL_STATE_CONFLICT', '이미 메뉴를 접수하고 있습니다.');
      }
      for (const table of ['meal_votes', 'meal_results', 'meal_candidates', 'meal_skips']) {
        db.prepare(`DELETE FROM ${table} WHERE meeting_id = ?`).run(meetingId);
      }
      setState(db, meetingId, 'COLLECTING');
    });
    res.status(204).end();
  });

  router.post('/finalize-vote', requireManager, readJson, write('VOTING', (req, meetingId) => {
    const candidates = listCandidates(db, meetingId);
    const highestCount = candidates[0]?.votes ?? 0;
    if (highestCount === 0) {
      throw new ApiError(409, 'MEAL_VOTES_REQUIRED', '한 표 이상 있어야 투표 결과를 확정할 수 있습니다.');
    }

    const leaders = candidates.filter((candidate) => candidate.votes === highestCount);
    const selection = req.body?.candidateId;
    if (selection === undefined && leaders.length > 1) {
      throw new ApiError(409, 'MEAL_TIE_SELECTION_REQUIRED', '동률입니다. 공동 1위 메뉴 중 하나를 골라 주세요.');
    }
    const candidateId = selection === undefined ? leaders[0].id : resourceId(selection);
    if (!leaders.some((candidate) => candidate.id === candidateId)) {
      throw new ApiError(409, 'MEAL_NOT_TOP_CANDIDATE', '현재 최다 득표 메뉴 중 하나를 선택해 주세요.');
    }
    saveResult(db, meetingId, candidateId, req.user.id, 'VOTE');
  }));

  return router;
}
