import { api } from './api.js';
import { clock, dateLabel, escapeHtml, lengthLabel, seoulTime } from './meeting-time.js';

const dayMs = 24 * 60 * 60 * 1000;
const halfHourMs = 30 * 60 * 1000;
const maxDates = 10;
const wheelItemHeight = 42;
export const kinds = { TEAM_MEETING: '팀 회의', CASUAL: '가벼운 모임', REGULAR: '정기 모임', OTHER: '기타' };

function addDays(date, days) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
}

function addMonths(month, count) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + count, 1)).toISOString().slice(0, 7);
}

// With onPaint, dragging over the dates selects or clears several at once.
export function monthCalendar(element, { month, today, isEnabled, isSelected, isInside, onPick, onPaint }) {
  element.className = 'month-calendar';
  element.innerHTML = `
    <div class="month-nav">
      <button type="button" data-month="-1" aria-label="이전 달">‹</button>
      <b aria-live="polite"></b>
      <button type="button" data-month="1" aria-label="다음 달">›</button>
    </div>
    <div class="calendar"></div>`;
  const grid = element.querySelector('.calendar');
  let painting = null;
  let handled = false;

  function draw() {
    const [year, number] = month.split('-').map(Number);
    const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
    const blanks = new Date(`${month}-01T00:00:00Z`).getUTCDay();
    const focused = grid.contains(document.activeElement) && document.activeElement.dataset.date;
    element.querySelector('b').textContent = `${year}년 ${number}월`;
    element.querySelector('[data-month="-1"]').disabled = month <= today.slice(0, 7);
    grid.innerHTML = [...'일월화수목금토'].map((name) => `<small>${name}</small>`).join('')
      + '<i></i>'.repeat(blanks)
      + Array.from({ length: days }, (_, i) => {
        const date = `${month}-${String(i + 1).padStart(2, '0')}`;
        return `<button type="button" data-date="${date}" aria-label="${dateLabel(date)}${date === today ? ', 오늘' : ''}" aria-pressed="${
          isSelected(date)}"${isInside?.(date) ? ' class="inside"' : ''}${date === today ? ' data-today' : ''}${isEnabled(date) ? '' : ' disabled'}>${i + 1}</button>`;
      }).join('')
      + Array.from({ length: (7 - (blanks + days) % 7) % 7 }, (_, i) => `<i>${i + 1}</i>`).join('');
    if (focused) grid.querySelector(`[data-date="${focused}"]`)?.focus();
  }

  element.querySelector('.month-nav').addEventListener('click', ({ target }) => {
    if (!target.dataset.month) return;
    month = addMonths(month, Number(target.dataset.month));
    draw();
  });
  grid.addEventListener('click', ({ target }) => {
    if (target.dataset.date && !handled) onPick(target.dataset.date);
    handled = false;
  });
  if (onPaint) {
    grid.addEventListener('pointerdown', ({ target, isPrimary, button }) => {
      handled = false;
      painting = target.dataset.date && isPrimary && !button
        ? { from: target.dataset.date, on: !isSelected(target.dataset.date) } : null;
    });
    grid.addEventListener('pointermove', (event) => {
      if (!painting) return;
      const to = document.elementFromPoint(event.clientX, event.clientY)?.dataset?.date;
      if (!to || (to === painting.from && !handled) || to === painting.to) return;
      // The grid is redrawn while painting, so it has to keep receiving the pointer.
      if (!handled) grid.setPointerCapture(event.pointerId);
      handled = true;
      painting.to = to;
      onPaint(painting.from, to, painting.on);
    });
    for (const type of ['pointerup', 'pointercancel']) {
      grid.addEventListener(type, () => {
        painting = null;
        // No click follows a canceled drag.
        if (type === 'pointercancel') handled = false;
      });
    }
  }
  draw();
  return {
    draw,
    show(date) {
      month = date.slice(0, 7);
      draw();
    },
  };
}

// A scrollable time list whose middle row is the selected value.
export function timeWheel(element, { from, to, value, onChange }) {
  const values = [];
  for (let minutes = from; minutes <= to; minutes += 30) values.push(minutes);
  element.setAttribute('aria-valuemin', from);
  element.setAttribute('aria-valuemax', to);
  element.innerHTML = values.map((minutes) => `<span>${clock(minutes)}</span>`).join('');
  let index = values.indexOf(value);

  function mark() {
    element.querySelector('.current')?.classList.remove('current');
    element.children[index].classList.add('current');
    element.setAttribute('aria-valuenow', values[index]);
    element.setAttribute('aria-valuetext', clock(values[index]));
  }
  function moveTo(next) {
    element.scrollTo({ top: Math.min(values.length - 1, Math.max(0, next)) * wheelItemHeight });
  }

  element.addEventListener('scroll', () => {
    // A hidden list loses its scroll position, which is not a choice.
    if (!element.offsetParent) return;
    const next = Math.min(values.length - 1, Math.max(0, Math.round(element.scrollTop / wheelItemHeight)));
    if (next === index) return;
    index = next;
    mark();
    onChange(values[index]);
  });
  // One notch of a mouse wheel is one step. The small moves of a touchpad add up to a step.
  let turned = 0;
  element.addEventListener('wheel', (event) => {
    if (event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    const direction = Math.sign(event.deltaY);
    if (direction !== Math.sign(turned)) turned = 0;
    turned += event.deltaMode ? direction * wheelItemHeight : event.deltaY;
    if (Math.abs(turned) < wheelItemHeight) return;
    turned = 0;
    moveTo(Math.round(element.scrollTop / wheelItemHeight) + direction);
  }, { passive: false });
  element.addEventListener('click', ({ target }) => {
    const item = [...element.children].indexOf(target);
    if (item >= 0) moveTo(item);
  });
  element.addEventListener('keydown', (event) => {
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: values.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    moveTo(next);
  });
  mark();
  // Shows the given or the current value, also after the list was hidden.
  return (next = values[index]) => {
    index = values.indexOf(next);
    mark();
    moveTo(index);
  };
}

// The answers close before the given date starts. Without times, the whole date is open.
// When the hours of today have begun, the meeting still has to fit after the deadline.
export function latestDeadline(date, { timeless, dayStartMin, dayEndMin, durationMin }) {
  if (timeless) return `${date}T${clock(1410)}`;
  const start = `${date}T${clock(dayStartMin)}`;
  return start > seoulTime(Date.now()) ? start : `${date}T${clock(Math.max(dayStartMin, dayEndMin - durationMin))}`;
}

export function setupCreateMeeting(container, { path, team, members, userId, showError, close }) {
  const today = seoulTime(Date.now()).slice(0, 10);
  const draft = { kind: null, dateMode: 'RANGE', dates: [], dayStartMin: 540, dayEndMin: 1320, durationMin: 60, timeless: false };
  const chosen = new Set(members.map(({ id }) => id));
  const wholeTeam = () => chosen.size === members.length;
  let rangeStart = '';
  let deadlineDate = '';
  let deadlineMin = 1080;
  let deadlineEdited = false;
  let noDeadline = false;

  container.innerHTML = `
    <div class="page-head create-head">
      <button type="button" class="back-link" data-close>‹ 이전</button>
      <h1 tabindex="-1">약속 만들기</h1>
    </div>
    <div class="create-layout">
      <form id="create-meeting-form" class="create-form" aria-label="약속 만들기" novalidate>
        <section>
          <h2 tabindex="-1">어떤 약속인가요?</h2>
          <div role="group" aria-labelledby="kind-label">
            <small id="kind-label">약속 종류(선택)</small>
            <div class="pills">${Object.entries(kinds).map(([kind, name]) =>
              `<button type="button" data-kind="${kind}" aria-pressed="false">${name}</button>`).join('')}</div>
          </div>
          <label>약속 제목 <input name="title" placeholder="최대 16자 입력 가능" maxlength="16" autocomplete="off" required aria-describedby="title-error"></label>
          <p class="error" id="title-error" role="alert" hidden></p>
        </section>
        <section>
          <div class="spread"><h2>누가 모이나요?</h2>
            <button type="button" class="member-count" data-people aria-haspopup="dialog">
              <svg class="icon" aria-hidden="true"><use href="#icon-people"/></svg><span></span><span aria-hidden="true">›</span>
            </button></div>
          <p class="error" role="alert" hidden></p>
        </section>
        <section>
          <h2 tabindex="-1">언제 만날까요?</h2>
          <div class="date-picker">
            <div data-calendar="dates"></div>
            <div class="pills" role="group" aria-label="날짜 선택 방식">
              <button type="button" data-mode="RANGE" aria-pressed="true">기간</button>
              <button type="button" data-mode="PICK" aria-pressed="false">하나씩</button>
            </div>
          </div>
          <small class="calendar-help" role="status"></small>
          <label class="check-card check-row"><span>시간 제한 없이 날짜만으로 약속일을 정하고 싶어요.</span><input type="checkbox" name="timeless"></label>
          <div class="time-wheels" data-timed>
            <div><small>하루 시작</small><div class="time-wheel" data-wheel="dayStartMin" role="spinbutton" tabindex="0" aria-label="하루 시작 시간"></div></div>
            <div><small>하루 끝</small><div class="time-wheel" data-wheel="dayEndMin" role="spinbutton" tabindex="0" aria-label="하루 끝 시간"></div></div>
          </div>
          <label class="spread duration" data-timed><span>예상 소요 시간<small>가장 많이 모일 수 있는 시간을 찾아드려요.</small></span> <select name="durationMin">${[30, 60, 90, 120, 150, 180, 240, 300, 360].map((n) =>
            `<option value="${n}"${n === draft.durationMin ? ' selected' : ''}>${lengthLabel(n)}</option>`).join('')}</select></label>
          <p class="error" role="alert" hidden></p>
        </section>
        <section>
          <h2 tabindex="-1">언제까지 응답할까요?</h2>
          <label class="check-card check-row"><span>마감 시간 없이 여유롭게 응답을 받을래요.</span><input type="checkbox" name="noDeadline"></label>
          <button type="button" class="deadline-field" data-deadline aria-expanded="false" aria-controls="deadline-picker" aria-describedby="deadline-help deadline-error"></button>
          <div id="deadline-picker" class="deadline-picker" hidden>
            <div data-calendar="deadline"></div>
            <div class="time-wheels"><div><small>마감 시각</small><div class="time-wheel" data-deadline-wheel role="spinbutton" tabindex="0" aria-label="마감 시각"></div></div></div>
          </div>
          <small id="deadline-help" hidden></small>
          <p class="error" id="deadline-error" role="alert" hidden></p>
        </section>
      </form>
      <div class="create-side">
        <aside class="time-card create-summary" aria-label="약속 요약"></aside>
        <div class="create-actions">
          <button type="submit" form="create-meeting-form">약속 만들기</button>
        </div>
      </div>
    </div>
    <dialog aria-labelledby="people-dialog-title">
      <div class="dialog-title-row">
        <h2 id="people-dialog-title">팀원 선택</h2>
        <form method="dialog"><button class="dialog-x" aria-label="닫기">×</button></form>
      </div>
      <div class="choices" role="group" aria-labelledby="people-dialog-title">${members.map(({ id, displayName }) =>
        `<label class="check-card"><input type="checkbox" name="participant" value="${id}" checked>
          <span>${escapeHtml(displayName)}${id === userId ? ' (나)' : ''}</span></label>`).join('')}</div>
      <p class="error" role="alert" hidden>한 명 이상 선택해 주세요.</p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-everyone></button>
        <button type="button" data-done>확인</button>
      </div>
    </dialog>`;

  const form = container.querySelector('form');
  const sections = [...form.querySelectorAll('section')];
  const submit = container.querySelector('[type="submit"]');
  const deadline = form.querySelector('[data-deadline]');
  const deadlinePicker = form.querySelector('#deadline-picker');
  const openPeople = form.querySelector('[data-people]');
  const { title } = form.elements;

  function drawSummary() {
    const { kind, dates, dayStartMin, dayEndMin, durationMin, timeless } = draft;
    const row = (name, value) => `<div class="spread">${name} <b>${value}</b></div>`;
    container.querySelector('.create-summary').innerHTML = `
      <small>${escapeHtml(team.name)}</small>
      <h2>${escapeHtml(title.value.trim()) || '새 약속'}</h2>
      ${row('참여 인원', `${wholeTeam() ? '팀 전체 ' : ''}${chosen.size}명`)}
      ${kind ? row('약속 종류', kinds[kind]) : ''}
      ${timeless ? row('정할 내용', '날짜만')
        : row('예상 소요 시간', lengthLabel(durationMin)) + row('후보 시간', `${clock(dayStartMin)} ~ ${clock(dayEndMin)}`)}
      ${noDeadline ? row('응답 마감', '없음') : ''}
      ${dates.length ? `<div class="date-tags">${dates.map((date) => `<span>${dateLabel(date)}</span>`).join('')}</div>` : ''}`;
  }

  const deadlineValue = () => `${deadlineDate}T${clock(deadlineMin)}`;

  const deadlineLimit = () => latestDeadline(draft.dates[0], draft);

  // Suggests the evening before the first date until the user picks a deadline.
  function suggestDeadline() {
    const [first] = draft.dates;
    // A time picked before any date is kept; only its date is suggested.
    const timeOnly = deadlineEdited && !deadlineDate;
    if (first && !timeOnly && deadlineValue() > deadlineLimit()) deadlineEdited = false;
    if (first && (timeOnly || !deadlineEdited)) {
      deadlineDate = addDays(first, -1);
      if (!timeOnly) deadlineMin = 1080;
      if (deadlineValue() <= seoulTime(Date.now())) {
        // The evening is over, so use the next half hour, which may already be the first date.
        const soon = seoulTime(Math.ceil((Date.now() + halfHourMs) / halfHourMs) * halfHourMs);
        const limit = deadlineLimit();
        const next = limit > seoulTime(Date.now()) && limit < soon ? limit : soon;
        deadlineDate = next.slice(0, 10);
        deadlineMin = Number(next.slice(11, 13)) * 60 + Number(next.slice(14));
      }
      deadlineCalendar.show(deadlineDate);
      restoreDeadline(deadlineMin);
    }
    deadlineCalendar.draw();
    drawDeadline();
  }

  function drawDeadline() {
    const [first] = draft.dates;
    deadline.textContent = deadlineDate ? `${dateLabel(deadlineDate)} ${clock(deadlineMin)}` : '마감 일시를 선택해 주세요';
    const help = form.querySelector('#deadline-help');
    help.hidden = noDeadline || !first;
    help.textContent = help.hidden ? ''
      : `${dateLabel(first)} ${draft.timeless ? '안에' : `${deadlineLimit().slice(11)}까지`} 마감할 수 있어요.`;
  }

  function setError(message = '', index = 2) {
    const error = sections[index].querySelector('.error');
    error.textContent = message;
    error.hidden = !message;
    const field = [title, openPeople, null, deadline][index];
    if (message) field?.setAttribute('aria-invalid', 'true');
    else field?.removeAttribute('aria-invalid');
  }

  function setDates(dates) {
    if (dates.length > maxDates) {
      setError(`날짜는 최대 ${maxDates}일까지 고를 수 있습니다.`);
      return false;
    }
    draft.dates = dates.sort();
    setError();
    setError('', 3);
    drawDates();
    suggestDeadline();
    drawSummary();
    return true;
  }

  function drawDates() {
    dateCalendar.draw();
    for (const button of form.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', button.dataset.mode === draft.dateMode);
    }
    const guide = draft.dateMode === 'PICK' ? ''
      : rangeStart ? '종료일을 선택하세요. ' : '시작일과 종료일을 차례로 선택하세요. ';
    form.querySelector('.calendar-help').textContent = `${guide}최대 ${maxDates}일까지 선택 가능합니다.`;
  }

  function datesBetween(from, to) {
    const [start, end] = [from, to].sort();
    const dates = [];
    for (let date = start; date <= end; date = addDays(date, 1)) dates.push(date);
    return dates;
  }

  function pickDate(date) {
    if (draft.dateMode === 'PICK') {
      setDates(draft.dates.includes(date) ? draft.dates.filter((item) => item !== date) : [...draft.dates, date]);
      return;
    }
    const start = rangeStart;
    rangeStart = start ? '' : date;
    if (!setDates(datesBetween(start || date, date))) rangeStart = start;
  }

  let beforePaint = [];
  const dateCalendar = monthCalendar(form.querySelector('[data-calendar="dates"]'), {
    today,
    month: today.slice(0, 7),
    isEnabled: (date) => date >= today,
    isSelected: (date) => draft.dates.includes(date),
    isInside: (date) => draft.dateMode === 'RANGE' && date > draft.dates[0] && date < draft.dates.at(-1),
    onPick: pickDate,
    onPaint(from, to, on) {
      const inside = datesBetween(from, to);
      if (draft.dateMode === 'RANGE') {
        rangeStart = '';
        setDates(inside.filter((date) => date >= today));
        return;
      }
      const rest = beforePaint.filter((date) => !inside.includes(date));
      setDates(on ? [...rest, ...inside.filter((date) => date >= today)] : rest);
    },
  });
  form.querySelector('[data-calendar="dates"]').addEventListener('pointerdown', () => {
    beforePaint = [...draft.dates];
  });

  const deadlineCalendar = monthCalendar(form.querySelector('[data-calendar="deadline"]'), {
    today,
    month: today.slice(0, 7),
    isEnabled: (date) => date >= today && (!draft.dates.length || date <= draft.dates[0]),
    isSelected: (date) => date === deadlineDate,
    onPick(date) {
      deadlineDate = date;
      deadlineEdited = true;
      setError('', 3);
      deadlineCalendar.draw();
      drawDeadline();
    },
  });
  const restoreDeadline = timeWheel(form.querySelector('[data-deadline-wheel]'), {
    from: 0,
    to: 1410,
    value: deadlineMin,
    onChange(value) {
      if (value === deadlineMin) return;
      deadlineMin = value;
      deadlineEdited = true;
      setError('', 3);
      drawDeadline();
    },
  });

  const wheels = [...form.querySelectorAll('[data-wheel]')].map((element) => {
    const key = element.dataset.wheel;
    return timeWheel(element, {
      from: key === 'dayStartMin' ? 0 : 30,
      to: key === 'dayStartMin' ? 1410 : 1440,
      value: draft[key],
      onChange(value) {
        draft[key] = value;
        setError();
        suggestDeadline();
        drawSummary();
      },
    });
  });

  // One message per section, in the order of the form.
  function validate() {
    const { dates, dayStartMin, dayEndMin, durationMin, timeless } = draft;
    const dateError = () => {
      if (!dates.length) return '날짜를 선택해 주세요.';
      if (timeless) return '';
      if (dayEndMin <= dayStartMin) return '끝 시간이 시작 시간보다 늦어야 해요.';
      return dayEndMin - dayStartMin > durationMin ? '' : '예상 소요 시간은 하루 시간대보다 짧아야 해요.';
    };
    const deadlineError = () => {
      if (noDeadline) {
        return dates.length === 1 && deadlineLimit() <= seoulTime(Date.now()) ? '오늘은 남은 시간이 부족합니다. 날짜나 시간대를 바꿔 주세요.' : '';
      }
      if (!deadlineDate) return dates.length ? '마감 일시를 선택해 주세요.' : '';
      if (dates.length && deadlineLimit() <= seoulTime(Date.now())) return '오늘은 남은 시간이 부족합니다. 날짜나 시간대를 바꿔 주세요.';
      if (deadlineValue() <= seoulTime(Date.now())) return '지금 이후의 시간을 선택해 주세요.';
      return !dates.length || deadlineValue() <= deadlineLimit() ? ''
        : `응답 마감은 ${dateLabel(dates[0])} ${deadlineLimit().slice(11)}까지만 정할 수 있어요.`;
    };
    return [title.value.trim() ? '' : '약속 제목을 1~16자로 입력해 주세요.',
      chosen.size ? '' : '참여할 팀원을 한 명 이상 선택해 주세요.', dateError(), deadlineError()];
  }

  async function create() {
    const { dates, dateMode, kind, timeless, ...times } = draft;
    submit.disabled = true;
    try {
      const { meeting } = await api(`${path}/meetings`, {
        title: title.value, kind, timeless, ...(timeless ? {} : times),
        dateMode, ...(dateMode === 'PICK' ? { dates } : { dateStart: dates[0], dateEnd: dates.at(-1) }),
        ...(wholeTeam() ? {} : { participantIds: [...chosen] }),
        deadlineAt: noDeadline ? null : `${deadlineValue()}:00+09:00`,
      });
      // Replaces the #new entry, so that the back button returns to the team page.
      location.replace(`${path}/meetings/${meeting.id}`);
    } catch (error) {
      showError(sections[3].querySelector('.error'), error);
      submit.disabled = false;
    }
  }

  container.querySelector('[data-close]').addEventListener('click', close);
  title.addEventListener('input', () => {
    setError('', 0);
    drawSummary();
  });
  const dialog = container.querySelector('dialog');
  const everyone = dialog.querySelector('[data-everyone]');
  const people = [...dialog.querySelectorAll('[name="participant"]')];
  const done = dialog.querySelector('[data-done]');
  let chosenBefore = [];
  function drawPeople() {
    done.disabled = !chosen.size;
    dialog.querySelector('.error').hidden = chosen.size > 0;
    openPeople.querySelector('span').textContent = `${chosen.size}명`;
    openPeople.setAttribute('aria-label', `팀원 선택, ${chosen.size}명 참여`);
    everyone.textContent = wholeTeam() ? '전체 해제' : '전체 선택';
    setError('', 1);
    drawSummary();
  }
  for (const input of people) {
    input.addEventListener('change', () => {
      if (input.checked) chosen.add(Number(input.value));
      else chosen.delete(Number(input.value));
      drawPeople();
    });
  }
  openPeople.addEventListener('click', () => {
    chosenBefore = [...chosen];
    dialog.showModal();
  });
  done.addEventListener('click', () => dialog.close());
  // Closed without anyone by × or Escape: the earlier choice comes back.
  dialog.addEventListener('close', () => {
    if (chosen.size) return;
    for (const id of chosenBefore) chosen.add(id);
    for (const input of people) input.checked = chosen.has(Number(input.value));
    drawPeople();
  });
  everyone.addEventListener('click', () => {
    const on = !wholeTeam();
    for (const input of people) {
      input.checked = on;
      if (on) chosen.add(Number(input.value));
      else chosen.delete(Number(input.value));
    }
    drawPeople();
  });
  deadline.addEventListener('click', () => {
    deadlinePicker.hidden = !deadlinePicker.hidden;
    deadline.setAttribute('aria-expanded', String(!deadlinePicker.hidden));
    if (!deadlinePicker.hidden) restoreDeadline();
  });
  form.elements.noDeadline.addEventListener('change', ({ target }) => {
    noDeadline = target.checked;
    deadline.hidden = noDeadline;
    deadlinePicker.hidden = true;
    deadline.setAttribute('aria-expanded', 'false');
    setError('', 3);
    drawDeadline();
    drawSummary();
  });
  form.elements.timeless.addEventListener('change', ({ target }) => {
    draft.timeless = target.checked;
    for (const field of form.querySelectorAll('[data-timed]')) field.hidden = target.checked;
    if (!target.checked) wheels.forEach((restore) => restore());
    setError();
    setError('', 3);
    suggestDeadline();
    drawSummary();
  });
  form.elements.durationMin.addEventListener('change', ({ target }) => {
    draft.durationMin = Number(target.value);
    setError();
    suggestDeadline();
    drawSummary();
  });
  for (const button of form.querySelectorAll('[data-mode]')) {
    button.addEventListener('click', () => {
      if (button.dataset.mode === draft.dateMode) return;
      draft.dateMode = button.dataset.mode;
      rangeStart = '';
      setDates([]);
    });
  }
  for (const button of form.querySelectorAll('[data-kind]')) {
    button.addEventListener('click', () => {
      const { kind } = button.dataset;
      draft.kind = draft.kind === kind ? null : kind;
      for (const item of form.querySelectorAll('[data-kind]')) {
        item.setAttribute('aria-pressed', item.dataset.kind === draft.kind);
      }
      drawSummary();
    });
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const messages = validate();
    messages.forEach(setError);
    const failed = messages.findIndex(Boolean);
    if (failed < 0) {
      create();
      return;
    }
    const target = [title, openPeople, sections[2].querySelector('h2'), noDeadline ? form.elements.noDeadline : deadline][failed];
    target.focus({ preventScroll: true });
    sections[failed].scrollIntoView({ block: 'start' });
  });

  drawPeople();
  drawDeadline();
  drawSummary();
  wheels.forEach((restore) => restore());
}
