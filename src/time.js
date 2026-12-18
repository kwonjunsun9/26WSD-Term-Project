import { Router, json } from 'express';
import { withReadTransaction, withWriteTransaction } from './db.js';
import { ApiError, readJson } from './http.js';
import { isParticipant, listParticipants } from './participants.js';

const minute = 60_000;
const day = 1440 * minute;
const maxDates = 10;

function seoulDate(ms) {
  return new Date(ms + 540 * minute).toISOString().slice(0, 10);
}

function midnight(date) {
  return Date.parse(`${date}T00:00:00+09:00`);
}

function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date)
    && Number.isFinite(midnight(date)) && seoulDate(midnight(date)) === date;
}

function instant(value) {
  const iso = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;
  if (typeof value !== 'string' || !iso.test(value) || !validDate(value.slice(0, 10))
      || !Number.isFinite(Date.parse(value))) {
    throw new ApiError(400, 'INVALID_INPUT', '시간대가 포함된 ISO 날짜와 시각을 입력해 주세요.');
  }
  return new Date(value).toISOString();
}

function rangeDates(start, end) {
  const length = (midnight(end) - midnight(start)) / day + 1;
  return Array.from({ length }, (_, i) => seoulDate(midnight(start) + i * day));
}

export function meetingKind(kind) {
  if (![null, 'TEAM_MEETING', 'CASUAL', 'REGULAR', 'OTHER'].includes(kind)) {
    throw new ApiError(400, 'INVALID_INPUT', '약속 종류를 확인해 주세요.');
  }
  return kind;
}

// An explicit null has no deadline: the leader closes the responses.
export function responseDeadline(value, dateEnd, now = Date.now()) {
  if (value === null) return null;
  const deadlineAt = instant(value);
  if (Date.parse(deadlineAt) <= now || Date.parse(deadlineAt) >= midnight(dateEnd) + day) {
    throw new ApiError(400, 'INVALID_INPUT', '지금 이후부터 마지막 후보일이 끝나기 전까지 마감 시각을 선택해 주세요.');
  }
  return deadlineAt;
}

export function meetingSchedule(body) {
  const now = Date.now();
  // Keep title-only meetings on the same defaults as the migration 003 backfill.
  if (Object.keys(body).every(key => ['title', 'description'].includes(key))) {
    const date = seoulDate(now + 2 * day);
    return {
      autoDeadline: true, kind: null, timeless: false, dateMode: 'RANGE', dateStart: date, dateEnd: date,
      dayStartMin: 540, dayEndMin: 1080, durationMin: 60, deadlineAt: new Date(now + day).toISOString(),
    };
  }

  const { kind = null, dateMode = 'RANGE', timeless = false } = body;
  if (typeof timeless !== 'boolean') {
    throw new ApiError(400, 'INVALID_INPUT', '시간 없이 정할지 여부를 확인해 주세요.');
  }
  // One slot per date, so that answers, ranking and confirmation work the same way.
  const { dayStartMin, dayEndMin, durationMin } = timeless
    ? { dayStartMin: 0, dayEndMin: 30, durationMin: 30 } : body;
  meetingKind(kind);
  let dates;
  if (dateMode === 'PICK') {
    if (!Array.isArray(body.dates) || !body.dates.length || body.dates.length > maxDates
        || !body.dates.every(validDate) || new Set(body.dates).size !== body.dates.length) {
      throw new ApiError(400, 'INVALID_INPUT', `서로 다른 날짜를 1~${maxDates}개 선택해 주세요.`);
    }
    dates = body.dates.toSorted();
  } else if (dateMode === 'RANGE') {
    const { dateStart, dateEnd } = body;
    if (!validDate(dateStart) || !validDate(dateEnd) || dateStart > dateEnd
        || midnight(dateEnd) - midnight(dateStart) >= maxDates * day) {
      throw new ApiError(400, 'INVALID_INPUT', `시작일부터 종료일까지 최대 ${maxDates}일을 선택해 주세요.`);
    }
    dates = rangeDates(dateStart, dateEnd);
  } else {
    throw new ApiError(400, 'INVALID_INPUT', '날짜 선택 방식을 확인해 주세요.');
  }

  const dateStart = dates[0];
  const dateEnd = dates.at(-1);
  if (dateStart < seoulDate(now)) {
    throw new ApiError(400, 'INVALID_INPUT', '오늘 이후의 날짜를 선택해 주세요.');
  }
  if (!timeless && (![dayStartMin, dayEndMin, durationMin].every(n => Number.isInteger(n) && n % 30 === 0)
      || dayStartMin < 0 || dayEndMin > 1440 || durationMin < 30 || durationMin > 360
      || durationMin >= dayEndMin - dayStartMin)) {
    throw new ApiError(400, 'INVALID_INPUT', '하루 시간대와 예상 소요 시간(30분~6시간)을 30분 단위로 확인해 주세요.');
  }
  const deadlineAt = responseDeadline(body.deadlineAt === null ? null : body.deadlineAt ?? body.deadline_at, dateEnd, now);
  return { kind, timeless, dateMode, dates, dateStart, dateEnd, dayStartMin, dayEndMin, durationMin, deadlineAt };
}

// A passed deadline closes the meeting without a write.
export function currentState({ state, deadlineAt }) {
  return state === 'RECRUITING' && deadlineAt && Date.parse(deadlineAt) <= Date.now() ? 'CLOSED' : state;
}

export function pickedDates(db, meetingId) {
  return db.prepare('SELECT meeting_date FROM meeting_dates WHERE meeting_id = ? ORDER BY meeting_date')
    .all(meetingId).map(row => row.meeting_date);
}

function readSchedule(db, meetingId) {
  const schedule = db.prepare(`
    SELECT state, kind, timeless, date_mode AS dateMode, date_start AS dateStart, date_end AS dateEnd,
      day_start_min AS dayStartMin, day_end_min AS dayEndMin, duration_min AS durationMin,
      deadline_at AS deadlineAt, canceled_at AS canceledAt
    FROM meetings WHERE id = ?
  `).get(meetingId);
  schedule.timeless = schedule.timeless === 1;
  schedule.state = currentState(schedule);
  schedule.dates = schedule.dateMode === 'PICK' ? pickedDates(db, meetingId) : rangeDates(schedule.dateStart, schedule.dateEnd);
  return schedule;
}

function dailySlots({ dates, dayStartMin, dayEndMin }) {
  const length = (dayEndMin - dayStartMin) / 30;
  return dates.map(date => Array.from({ length }, (_, i) =>
    new Date(midnight(date) + (dayStartMin + 30 * i) * minute).toISOString()));
}

export function rankStarts(days, available, durationMin, isOver = () => false) {
  const size = durationMin / 30;
  const candidates = [];
  for (const slots of days) {
    for (let i = 0; i + size <= slots.length; i++) {
      const startAt = slots[i];
      if (isOver(startAt)) continue;
      let participants = available.get(startAt);
      for (let j = 1; j < size && participants.size; j++) {
        participants = participants.intersection(available.get(slots[i + j]));
      }
      if (participants.size) candidates.push({ startAt, count: participants.size, userIds: [...participants] });
    }
  }
  candidates.sort((a, b) => b.count - a.count);
  let rank = 0;
  for (const [i, candidate] of candidates.entries()) {
    if (candidate.count !== candidates[i - 1]?.count) rank = i + 1;
    candidate.rank = rank;
  }
  return candidates;
}

// A time that has begun cannot be chosen any more. A timeless meeting lasts until its date ends.
function startIsOver({ state, timeless }) {
  if (state === 'CONFIRMED') return () => false;
  const limit = Date.now() - (timeless ? day : 0);
  return startAt => Date.parse(startAt) <= limit;
}

function availability(db, meetingId, days) {
  const available = new Map(days.flat().map(start => [start, new Set()]));
  const rows = db.prepare(`
    SELECT slot_start, user_id FROM availability WHERE meeting_id = ? AND user_id IN (
      SELECT user_id FROM team_members WHERE team_id = availability.team_id AND removed_at IS NULL)
    ORDER BY user_id
  `).all(meetingId);
  for (const row of rows) available.get(row.slot_start).add(row.user_id);
  return available;
}

function readTime(db, meeting, userId) {
  const schedule = readSchedule(db, meeting.id);
  const days = dailySlots(schedule);
  const available = availability(db, meeting.id, days);
  const ranked = rankStarts(days, available, schedule.durationMin, startIsOver(schedule));
  const members = listParticipants(db, meeting).toSorted((a, b) => a.id - b.id);
  const result = db.prepare(`
    SELECT start_at AS startAt, finalized_by AS finalizedBy, finalized_at AS finalizedAt
    FROM time_results WHERE meeting_id = ?
  `).get(meeting.id);
  const slots = Array.from(available, ([startAt, ids]) => ({ startAt, count: ids.size, userIds: [...ids] }));
  // A response may have no slots, when the member is not available at any time.
  const answered = new Set(db.prepare(`
    SELECT user_id FROM time_responses WHERE meeting_id = ?
    UNION SELECT user_id FROM availability WHERE meeting_id = ?
  `).all(meeting.id, meeting.id).map(row => row.user_id));
  const responded = new Set(members.map(member => member.id).filter(id => answered.has(id)));
  return {
    ...schedule, headcount: members.length, responseCount: responded.size,
    members: members.map(({ id, displayName }) => ({ id, displayName, responded: responded.has(id) })),
    canRespond: members.some(member => member.id === userId),
    mySlots: slots.filter(slot => slot.userIds.includes(userId)).map(slot => slot.startAt),
    slots, priorities: ranked.slice(0, 5),
    // Nobody is left at the confirmed time when all of its attendees were removed from the team.
    result: result ? { ...result, userIds: ranked.find(item => item.startAt === result.startAt)?.userIds ?? [] } : null,
  };
}

export function createTimeRouter(db, requireManager) {
  const router = Router();

  router.get('/', (req, res) => {
    const time = withReadTransaction(db, () => readTime(db, req.meeting, req.user.id));
    res.json({ role: req.team.role, time });
  });

  function write(states, action) {
    return (req, res) => {
      withWriteTransaction(db, () => {
        const schedule = readSchedule(db, req.meeting.id);
        if (!states.includes(schedule.state)) {
          throw new ApiError(409, 'TIME_STATE_CONFLICT', '현재 약속 상태에서는 요청을 처리할 수 없습니다.');
        }
        action(req, req.meeting.id, schedule);
      });
      res.status(204).end();
    };
  }

  // Older meetings have up to 14 days. Their full grid has 672 ISO timestamps, more than the shared JSON limit.
  router.put('/availability', json({ limit: '32kb' }), write(['RECRUITING'], (req, id, schedule) => {
    if (!isParticipant(db, id, req.user.id)) {
      throw new ApiError(403, 'TIME_PARTICIPANT_REQUIRED', '이 약속에 참여하는 팀원만 응답할 수 있습니다.');
    }
    if (!Array.isArray(req.body?.slots)) {
      throw new ApiError(400, 'INVALID_INPUT', '가능한 시간 목록을 입력해 주세요.');
    }
    const allowed = new Set(dailySlots(schedule).flat());
    const slots = new Set(req.body.slots.map(instant));
    for (const slot of slots) {
      if (!allowed.has(slot)) {
        throw new ApiError(400, 'INVALID_INPUT', '후보 날짜와 시간대 안에서 30분 단위로 선택해 주세요.');
      }
    }
    db.prepare('DELETE FROM availability WHERE meeting_id = ? AND user_id = ?').run(id, req.user.id);
    const insert = db.prepare('INSERT INTO availability (team_id, meeting_id, user_id, slot_start) VALUES (?, ?, ?, ?)');
    for (const slot of slots) insert.run(req.team.id, id, req.user.id, slot);
    db.prepare(`
      INSERT INTO time_responses (team_id, meeting_id, user_id, responded_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(meeting_id, user_id) DO UPDATE SET responded_at = excluded.responded_at
    `).run(req.team.id, id, req.user.id, new Date().toISOString());
  }));

  router.post('/close', requireManager, write(['RECRUITING'], (_req, id) => {
    db.prepare("UPDATE meetings SET state = 'CLOSED' WHERE id = ?").run(id);
  }));

  router.post('/cancel', requireManager, write(['RECRUITING', 'CLOSED'], (_req, id) => {
    db.prepare("UPDATE meetings SET state = 'CANCELED', canceled_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
  }));

  router.post('/confirm', requireManager, readJson, write(['CLOSED'], (req, id, schedule) => {
    const startAt = instant(req.body?.startAt);
    const days = dailySlots(schedule);
    const ranked = rankStarts(days, availability(db, id, days), schedule.durationMin, startIsOver(schedule));
    // A time for one person only counts when no time suits more people.
    if (!ranked.some(item => (item.count >= 2 || item.rank === 1) && item.startAt === startAt)) {
      throw new ApiError(409, 'TIME_NOT_AVAILABLE', '아직 지나지 않은 시간 중 2명 이상 참여할 수 있는 시간을 선택해 주세요.');
    }
    db.prepare("UPDATE meetings SET state = 'CONFIRMED' WHERE id = ?").run(id);
    db.prepare('INSERT INTO time_results (team_id, meeting_id, start_at, finalized_by) VALUES (?, ?, ?, ?)')
      .run(req.team.id, id, startAt, req.user.id);
  }));

  return router;
}
