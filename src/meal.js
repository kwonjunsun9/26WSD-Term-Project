import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { withReadTransaction, withWriteTransaction } from './db.js';
import { ApiError, readJson, resourceId, textField } from './http.js';

const defaultMeals = [
  '비빔밥', '제육볶음', '김치찌개', '순두부찌개', '국밥', '돈가스',
  '짜장면', '쌀국수', '초밥', '파스타', '햄버거', '카레',
];

function mealState(db, meetingId) {
  return db.prepare('SELECT state FROM meal_decisions WHERE meeting_id = ?').get(meetingId).state;
}

function requireState(db, meetingId, expected) {
  if (mealState(db, meetingId) !== expected) {
    const message = {
      COLLECTING: '후보 접수가 이미 마감되었습니다.',
      CLOSED: '후보 접수 마감 직후에만 결정 방식을 선택할 수 있습니다.',
      VOTING: '투표가 진행 중일 때만 할 수 있습니다.',
    };
    throw new ApiError(409, 'MEAL_STATE_CONFLICT', message[expected]);
  }
}

function setState(db, meetingId, state) {
  db.prepare('UPDATE meal_decisions SET state = ? WHERE meeting_id = ?').run(state, meetingId);
}

function listCandidates(db, meetingId) {
  return db.prepare(`
    SELECT c.id, c.name, c.submitted_by AS submittedBy, u.display_name AS submittedByName,
      (SELECT count(*) FROM meal_votes v WHERE v.meeting_id = c.meeting_id AND v.candidate_id = c.id) AS votes
    FROM meal_candidates c JOIN users u ON u.id = c.submitted_by
    WHERE c.meeting_id = ? ORDER BY votes DESC, c.id
  `).all(meetingId);
}

function requireCandidate(db, meetingId, candidateId) {
  const candidate = db.prepare('SELECT submitted_by FROM meal_candidates WHERE meeting_id = ? AND id = ?')
    .get(meetingId, candidateId);
  if (!candidate) throw new ApiError(404, 'MEAL_CANDIDATE_NOT_FOUND', '이 회의의 메뉴 후보를 찾을 수 없습니다.');
  return candidate;
}

function readMeal(db, meetingId, userId) {
  return withReadTransaction(db, () => {
    const state = mealState(db, meetingId);
    const candidates = listCandidates(db, meetingId);
    const vote = db.prepare('SELECT candidate_id FROM meal_votes WHERE meeting_id = ? AND user_id = ?')
      .get(meetingId, userId);
    const result = db.prepare(`
      SELECT r.candidate_id AS candidateId, c.name, r.method, r.finalized_at AS finalizedAt
      FROM meal_results r JOIN meal_candidates c ON c.meeting_id = r.meeting_id AND c.id = r.candidate_id
      WHERE r.meeting_id = ?
    `).get(meetingId);
    return { state, candidates, votedCandidateId: vote?.candidate_id ?? null, result: result ?? null };
  });
}

function saveResult(db, meetingId, candidateId, userId, method) {
  setState(db, meetingId, 'FINALIZED');
  db.prepare('INSERT INTO meal_results (meeting_id, candidate_id, finalized_by, method) VALUES (?, ?, ?, ?)')
    .run(meetingId, candidateId, userId, method);
}

export function createMealRouter(db, requireLeader) {
  const router = Router();

  // Read the current state only after acquiring the database write lock.
  function write(expected, action) {
    return (req, res) => {
      const meetingId = req.meeting.id;
      const candidate = withWriteTransaction(db, () => {
        requireState(db, meetingId, expected);
        return action(req, meetingId);
      });
      if (candidate) return res.status(201).json({ candidate });
      return res.status(204).end();
    };
  }

  function ownedCandidateId(req, meetingId) {
    const candidateId = resourceId(req.params.candidateId);
    const candidate = requireCandidate(db, meetingId, candidateId);
    if (candidate.submitted_by !== req.user.id) {
      throw new ApiError(403, 'MEAL_CANDIDATE_OWNER_REQUIRED', '후보를 제안한 사용자만 수정하거나 삭제할 수 있습니다.');
    }
    return candidateId;
  }

  router.get('/', (req, res) => {
    res.json({ role: req.team.role, meal: readMeal(db, req.meeting.id, req.user.id) });
  });

  router.post('/recommendation', (req, res) => {
    requireState(db, req.meeting.id, 'COLLECTING');
    res.json({ name: defaultMeals[randomInt(defaultMeals.length)] });
  });

  router.post('/candidates', readJson, write('COLLECTING', (req, meetingId) => {
    const name = textField(req.body?.name, '메뉴 이름', 80);
    return db.prepare(`
      INSERT INTO meal_candidates (meeting_id, submitted_by, name) VALUES (?, ?, ?)
      RETURNING id, name, submitted_by AS submittedBy
    `).get(meetingId, req.user.id, name);
  }));

  router.patch('/candidates/:candidateId', readJson, write('COLLECTING', (req, meetingId) => {
    const candidateId = ownedCandidateId(req, meetingId);
    const name = textField(req.body?.name, '메뉴 이름', 80);
    db.prepare('UPDATE meal_candidates SET name = ? WHERE meeting_id = ? AND id = ?')
      .run(name, meetingId, candidateId);
  }));

  router.delete('/candidates/:candidateId', write('COLLECTING', (req, meetingId) => {
    const candidateId = ownedCandidateId(req, meetingId);
    db.prepare('DELETE FROM meal_candidates WHERE meeting_id = ? AND id = ?').run(meetingId, candidateId);
  }));

  router.post('/close', requireLeader, write('COLLECTING', (_req, meetingId) => {
    if (!db.prepare('SELECT 1 FROM meal_candidates WHERE meeting_id = ? LIMIT 1').get(meetingId)) {
      throw new ApiError(409, 'MEAL_CANDIDATES_REQUIRED', '후보가 한 개 이상 있어야 접수를 마감할 수 있습니다.');
    }
    setState(db, meetingId, 'CLOSED');
  }));

  router.post('/open-voting', requireLeader, write('CLOSED', (_req, meetingId) => {
    setState(db, meetingId, 'VOTING');
  }));

  router.post('/votes', readJson, write('VOTING', (req, meetingId) => {
    const candidateId = resourceId(req.body?.candidateId);
    requireCandidate(db, meetingId, candidateId);
    const { changes } = db.prepare(`
      INSERT INTO meal_votes (meeting_id, user_id, candidate_id) VALUES (?, ?, ?)
      ON CONFLICT(meeting_id, user_id) DO NOTHING
    `).run(meetingId, req.user.id, candidateId);
    if (changes === 0) throw new ApiError(409, 'MEAL_ALREADY_VOTED', '이 회의에서 이미 투표했습니다.');
  }));

  router.post('/finalize-random', requireLeader, write('CLOSED', (req, meetingId) => {
    const candidates = db.prepare('SELECT id FROM meal_candidates WHERE meeting_id = ?').all(meetingId);
    const winner = candidates[randomInt(candidates.length)];
    saveResult(db, meetingId, winner.id, req.user.id, 'RANDOM');
  }));

  router.post('/finalize-vote', requireLeader, readJson, write('VOTING', (req, meetingId) => {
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
