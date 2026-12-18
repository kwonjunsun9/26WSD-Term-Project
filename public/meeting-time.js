import { api } from './api.js';

const minute = 60 * 1000;
const maxRanked = 5;
const daysPerPage = 3;
const longPressMs = 300;
const deadlineRetryMs = 5000;
// Shown by the next setup, because refreshMeeting() replaces the panel.
let pendingNotice = '';

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

export function dateLabel(date) {
  const [, month, day] = date.split('-').map(Number);
  return `${month}/${day}(${'일월화수목금토'[new Date(`${date}T00:00:00Z`).getUTCDay()]})`;
}

export function clock(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

// Meeting times are always Korean time, whatever the device time zone is.
export function seoulTime(ms) {
  return new Date(ms + 540 * minute).toISOString().slice(0, 16);
}

function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"/></svg>`;
}

function bar(count, total) {
  return `<div class="track"><i style="width:${total ? 100 * count / total : 0}%"></i></div>`;
}

// Whole hours read as hours, and the others as minutes.
export function lengthLabel(minutes) {
  return minutes % 60 ? `${minutes}분` : `${minutes / 60}시간`;
}

function durationLabel(slotCount) {
  const hours = Math.floor(slotCount / 2);
  return [(hours || !slotCount) && `${hours}시간`, slotCount % 2 && '30분'].filter(Boolean).join(' ');
}

function remaining(deadlineAt) {
  return Math.max(0, Math.ceil((Date.parse(deadlineAt) - Date.now()) / 1000));
}

function countdown(seconds) {
  const days = seconds >= 48 * 3600 ? Math.floor(seconds / 86400) : 0;
  const rest = seconds - days * 86400;
  const text = [Math.floor(rest / 3600), Math.floor(rest / 60) % 60, rest % 60]
    .map((n) => String(n).padStart(2, '0')).join(':');
  return days ? `${days}일 ${text}` : text;
}

export async function setupTime(panel, context) {
  const { path, showError } = context;
  const manager = context.canManage;
  let { time } = await api(`${path}/time`);
  if (!panel.isConnected) return;
  // The state changed after the shared header was loaded.
  if (time.state !== context.meeting.state) {
    await context.refreshMeeting();
    return;
  }

  const recruiting = time.state === 'RECRUITING';
  const perDay = time.slots.length / time.dates.length;
  const slotIndex = new Map(time.slots.map((slot, index) => [slot.startAt, index]));
  const length = time.durationMin / 30;
  const { timeless } = time;
  const words = timeless
    ? { unit: '날짜', subject: '날짜가', object: '날짜를', by: '날짜로' }
    : { unit: '시간', subject: '시간이', object: '시간을', by: '시간으로' };
  const mobile = matchMedia('(max-width: 680px)');
  // Without room for two columns, the ranked times get their own tab instead of a place below the timetable.
  const stacked = matchMedia('(max-width: 900px)');
  const life = new AbortController();
  let saved = new Set(time.mySlots.map((start) => slotIndex.get(start)));
  let mine = new Set(saved);
  const answered = () => time.members.some((member) => member.id === context.userId && member.responded);
  let responded = answered();
  // A saved answer stays locked until the member chooses to edit it.
  let editing = !responded;
  // Members who were not chosen for this meeting can only look at the results.
  const answering = recruiting && time.canRespond;
  let showResults = !answering;
  const ranks = ['RECRUITING', 'CLOSED'].includes(time.state);
  // Only used when stacked. After the responses close, choosing a time comes next.
  let listing = time.state === 'CLOSED';
  let offset = 0;
  let cursor = 0;
  let lastLoad = 0;
  let busy = false;

  panel.innerHTML = `
    <p class="time-notice" role="status" tabindex="-1" hidden></p>
    <p class="error time-error" role="alert" hidden></p>
    <div class="schedule"></div>
    <dialog class="time-dialog" aria-labelledby="time-dialog-title"></dialog>`;
  const errorMessage = panel.querySelector('.time-error');
  const schedule = panel.querySelector('.schedule');
  const dialog = panel.querySelector('dialog');

  const day = (index) => Math.floor(index / perDay);
  const startMin = (index) => time.dayStartMin + index % perDay * 30;
  const slotLabel = (index) => timeless ? dateLabel(time.dates[day(index)]) : `${dateLabel(time.dates[day(index)])} ${clock(startMin(index))}`;
  const rangeLabel = (index) => timeless ? slotLabel(index) : `${slotLabel(index)}–${clock(startMin(index) + time.durationMin)}`;
  // A meeting that includes today may have times that are already over.
  const isPast = (index) => Date.parse(time.slots[index].startAt) + (timeless ? 86_400_000 : 0) <= Date.now();
  const changes = () => [...mine].filter((id) => !saved.has(id)).length + [...saved].filter((id) => !mine.has(id)).length;
  const names = (members) => members.map((member) => escapeHtml(member.displayName)).join(', ') || '없음';
  const included = (ids) => time.members.filter((member) => ids.includes(member.id));
  // Before confirmation, people who have not answered are not listed as unavailable.
  const excluded = (ids) => time.members.filter((member) =>
    !ids.includes(member.id) && (time.state === 'CONFIRMED' || member.responded));

  async function load() {
    lastLoad += 1;
    const current = lastLoad;
    const latest = await api(`${path}/time`);
    // A newer request has the latest data.
    if (current !== lastLoad) return;
    // Checked after the response, so that slots picked in the meantime are kept.
    const unsaved = changes() > 0;
    time = latest.time;
    responded = answered();
    saved = new Set(time.mySlots.map((start) => slotIndex.get(start)));
    if (!unsaved) mine = new Set(saved);
    if (panel.isConnected && time.state !== context.meeting.state) {
      pendingNotice = '약속 상태가 바뀌어 최신 내용으로 새로고침했습니다.';
      await context.refreshMeeting();
    }
  }

  // Shows a changed deadline without losing the slots that are not saved yet.
  context.updateTime = async () => {
    await load();
    draw();
  };

  // Keeps the dialog open with the message when the action fails.
  // With next or back, the buttons lead to another question in the same dialog.
  function ask({ title, body = '', confirm, danger = false, action, next, back }) {
    if (busy) return;
    dialog.innerHTML = `
      <div class="dialog-title-row">
        <h2 id="time-dialog-title">${title}</h2>
        <form method="dialog"><button class="dialog-x" aria-label="닫기">×</button></form>
      </div>
      ${body}
      <p class="error" role="alert" hidden></p>
      ${confirm ? `<div class="dialog-actions">
        <button type="button" data-yes${danger ? ' class="danger"' : ''}>${confirm}</button>
        <button type="button" class="secondary" data-no>아니오</button>
      </div>` : ''}`;
    dialog.querySelector('[data-no]')?.addEventListener('click', back ?? (() => dialog.close()));
    const yes = dialog.querySelector('[data-yes]');
    yes?.addEventListener('click', next ?? (async () => {
      const message = dialog.querySelector('[role="alert"]');
      const setBusy = (value) => {
        busy = value;
        for (const button of dialog.querySelectorAll('button')) button.disabled = value;
      };
      setBusy(true);
      message.hidden = true;
      try {
        try {
          await action();
        } catch (error) {
          if (error.status !== 409) throw error;
          pendingNotice = '다른 사람이 먼저 바꿨어요. 최신 내용으로 새로고침했습니다.';
          await context.refreshMeeting();
        }
        dialog.close();
      } catch (error) {
        pendingNotice = '';
        showError(message, error);
      } finally {
        setBusy(false);
      }
    }));
    if (!dialog.open) dialog.showModal();
  }

  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });

  function changeState(name, data) {
    return async () => {
      await api(`${path}/time/${name}`, data, 'POST');
      await context.refreshMeeting();
    };
  }

  function myRanges() {
    const rows = time.dates.map((date, d) => {
      const ranges = [];
      for (let i = 0; i < perDay; i += 1) {
        if (!mine.has(d * perDay + i)) continue;
        const first = i;
        while (i + 1 < perDay && mine.has(d * perDay + i + 1)) i += 1;
        ranges.push(`${clock(startMin(first))}–${clock(startMin(i) + 30)}`);
      }
      return ranges.length ? `<div><b>${dateLabel(date)}</b><span>${timeless ? '가능' : ranges.join(' · ')}</span></div>` : '';
    }).join('');
    return `<div class="time-list">${rows || `<p>선택한 ${words.subject} 없습니다.</p>`}</div>`;
  }

  function askSave() {
    ask({
      title: mine.size ? `이 ${words.by} 저장하시겠습니까?` : `가능한 ${words.subject} 없나요?`,
      body: mine.size ? myRanges() : `<p>가능한 ${words.unit} 없음으로 응답합니다. 마감 전까지 바꿀 수 있어요.</p>`,
      confirm: '저장',
      async action() {
        const sent = new Set(mine);
        const slots = [...sent].sort((a, b) => a - b).map((index) => time.slots[index].startAt);
        await api(`${path}/time/availability`, { slots }, 'PUT');
        saved = sent;
        responded = true;
        editing = false;
        draw();
        try {
          await load();
          draw();
        } catch (error) {
          showError(errorMessage, error);
        }
      },
    });
  }

  function ranking() {
    const ranked = [];
    for (let first = 0; first < time.slots.length; first += 1) {
      if (first % perDay + length > perDay || (time.state !== 'CONFIRMED' && isPast(first))) continue;
      let { userIds } = time.slots[first];
      for (let i = 1; i < length && userIds.length; i += 1) {
        const next = time.slots[first + i].userIds;
        userIds = userIds.filter((id) => next.includes(id));
      }
      if (userIds.length) ranked.push({ first, userIds });
    }
    ranked.sort((a, b) => b.userIds.length - a.userIds.length || a.first - b.first);
    return ranked;
  }

  function candidate({ first, userIds }, [yes, no], badge = '') {
    return `<div class="candidate">
      <div class="capacity">
        <b>${rangeLabel(first)}</b>${badge}
        ${bar(userIds.length, time.headcount)}<strong>${userIds.length}/${time.headcount}명</strong>
      </div>
      <div class="people"><b>${yes}</b><span>${names(included(userIds))}</span></div>
      <div class="people out"><b>${no}</b><span>${names(excluded(userIds))}</span></div>
    </div>`;
  }

  function priorityCard() {
    const ranked = ranking();
    const best = ranked[0]?.userIds.length;
    return `<section class="time-card priority" aria-labelledby="priority-title">
      <div class="spread"><h2 id="priority-title">가능한 시간</h2>
        ${ranked.length && manager && time.state === 'CLOSED'
          ? `<button type="button" data-choose aria-haspopup="dialog">${words.unit} 확정</button>` : ''}</div>
      ${ranked.length ? '' : `<p class="empty-note">${time.state === 'CLOSED' ? `남은 ${words.unit} 중에는` : '아직'} 함께 참여할 수 있는 팀원이 없어요.</p>`}
      ${ranked.slice(0, maxRanked).map((item) => candidate(item, ['가능', '불가능'],
        item.userIds.length === best ? '<span class="most">최다 참여</span>' : '')).join('')}
    </section>`;
  }

  // Same rule as the server: two or more people, or the best time when nobody else can join.
  function askConfirm(chosen) {
    const all = ranking();
    const ranked = all.filter(({ userIds }) => userIds.length >= Math.min(2, all[0].userIds.length));
    ask({
      title: `${words.unit} 확정하기`, confirm: '확정',
      body: `<div class="choices" role="radiogroup" aria-labelledby="time-dialog-title">${ranked.map(({ first, userIds }) =>
          `<label class="check-card"><input type="radio" name="start" value="${first}"${first === chosen ? ' checked' : ''}>
            <span>${rangeLabel(first)}</span><b>${userIds.length}/${time.headcount}명</b></label>`).join('')}</div>`,
      next() {
        const index = Number(dialog.querySelector('[name="start"]:checked').value);
        ask({
          title: `${words.object} 확정하시겠습니까?`, confirm: '예',
          body: `<p class="chosen-time">${rangeLabel(index)}</p>`,
          action: changeState('confirm', { startAt: time.slots[index].startAt }),
          back: () => askConfirm(index),
        });
      },
    });
    const yes = dialog.querySelector('[data-yes]');
    // The time chosen before may have passed in the meantime.
    yes.disabled = !dialog.querySelector('[name="start"]:checked');
    dialog.querySelector('.choices').addEventListener('change', () => {
      yes.disabled = false;
    });
  }

  function leadCard() {
    if (recruiting && !answering) {
      return '<p class="time-card">이 약속의 참여 팀원이 아니에요. 결과만 볼 수 있어요.</p>';
    }
    if (recruiting) {
      return showResults ? '' : `<section class="time-card my-times" aria-labelledby="my-times-title">
        <div class="my-title"><h2 id="my-times-title">내가 응답한 ${words.unit}</h2>
          <span class="responded${editing ? ' is-editing' : ''}" data-answered role="status" hidden>${
            editing ? `${icon('edit')}수정 중` : `${icon('check')}응답 완료`}</span></div>
        <button type="button" data-key="times" class="my-total" aria-haspopup="dialog"></button>
        <div class="spread save-bar"><small>${responded ? '' : '아직 응답하지 않았습니다.'}</small>
          <b class="save-total"></b>
          <button type="button" data-key="save" data-save></button></div>
      </section>`;
    }
    if (time.state === 'CLOSED') {
      return manager ? '' : `<p class="time-card">${words.object} 확정하는 중입니다.</p>`;
    }
    if (time.state === 'CANCELED') {
      const [date, at] = seoulTime(Date.parse(time.canceledAt)).split('T');
      return `<section class="time-card canceled"><h2>취소된 약속입니다.</h2>
        <p>${dateLabel(date)} ${at}에 취소되었습니다.<br>응답 내역은 기록으로 남아 있습니다.</p></section>`;
    }
    const { startAt, userIds } = time.result;
    return `<section class="time-card" aria-labelledby="confirmed-title">
        <h2 id="confirmed-title">확정된 ${words.unit}</h2>
        ${candidate({ first: slotIndex.get(startAt), userIds }, ['참여', '불참'])}
      </section>`;
  }

  function cell(index) {
    const label = slotLabel(index);
    const attributes = `type="button" class="slot" data-index="${index}" tabindex="${index === cursor ? 0 : -1}"`;
    if (!showResults) {
      const past = isPast(index);
      return `<button ${attributes} aria-label="${label}${past ? ', 지난 시간' : ''}" aria-pressed="${mine.has(index)}"${
        past ? ' data-past title="지난 시간은 선택할 수 없어요"' : ''}${editing && !past ? '' : ' aria-disabled="true"'}></button>`;
    }
    const { count } = time.slots[index];
    const some = count ? ` data-some style="--level:${100 * count / time.headcount}%"` : '';
    if (time.state === 'CONFIRMED') {
      const first = slotIndex.get(time.result.startAt);
      const chosen = index >= first && index < first + length;
      return `<button ${attributes} aria-label="${label}, ${count}명 가능${chosen ? `, 확정된 ${words.unit}` : ''}"${chosen ? ' data-chosen' : some}></button>`;
    }
    const all = count > 0 && count === time.headcount;
    return `<button ${attributes} aria-label="${label}, ${count}명 가능"${all ? ' data-all' : some}></button>`;
  }

  // What a dark cell with a check stands for.
  const allKey = `<span class="all-key">${time.state === 'CONFIRMED' ? '확정' : '전원'}</span>`;

  function viewTabs() {
    const view = (name, label, pressed) =>
      `<button type="button" data-key="view-${name}" data-view="${name}" aria-pressed="${pressed}">${label}</button>`;
    const own = answering ? view('mine', '내 시간', !showResults) : '';
    if (!stacked.matches) return own ? `<div class="views">${own}${view('results', '결과', showResults)}</div>` : '<h2>결과</h2>';
    if (!ranks) return `<div class="spread result-head"><h2>결과</h2>${allKey}</div>`;
    return `<div class="view-bar"><div class="views">${own}${
      view('results', '결과', showResults && !listing)}${
      view('list', '가능한 시간', showResults && listing)}</div></div>`;
  }

  function gridSection() {
    const paged = mobile.matches && time.dates.length > daysPerPage;
    if (!paged) offset = 0;
    const columns = time.dates.slice(offset, paged ? offset + daysPerPage : undefined);
    if (day(cursor) < offset || day(cursor) >= offset + columns.length) cursor = offset * perDay;
    const keyRow = ranks || !stacked.matches;
    return `<section class="time-main" aria-label="시간표">
      ${stacked.matches ? '' : viewTabs()}
      ${showResults ? keyRow ? `<div class="who">${allKey}</div>` : ''
        : `<div class="spread input-help">${editing
          ? `<small>클릭하거나 꾹 눌러 드래그해서 가능한 ${words.object} 선택할 수 있습니다.</small>
          <button type="button" class="secondary" data-key="clear" data-clear>전체 삭제</button>`
          : '<small>저장한 응답입니다. 바꾸려면 수정하기를 눌러 주세요.</small><button type="button" class="edit-answer" data-edit>수정하기</button>'}</div>`}
      ${paged ? `<div class="spread pager">
        <button type="button" class="secondary" data-key="previous" data-page="-1" aria-label="이전 날짜"${offset ? '' : ' disabled'}>‹</button>
        <b>${dateLabel(columns[0])}${columns.length > 1 ? ` ~ ${dateLabel(columns.at(-1))}` : ''}</b>
        <button type="button" class="secondary" data-key="next" data-page="1" aria-label="다음 날짜"${offset + columns.length < time.dates.length ? '' : ' disabled'}>›</button>
      </div>` : ''}
      <div class="grid-frame"><div class="grid-scroll"><div class="slots${timeless ? ' timeless' : ''}" role="group" aria-label="${timeless ? '날짜별 응답.' : '30분 단위 시간표.'} 방향키로 이동할 수 있어요."
        style="--days:${columns.length};--rows:${perDay}">
        <span></span>${columns.map((date) => `<b>${dateLabel(date)}</b>`).join('')}
        ${Array.from({ length: perDay }, (_, i) => `<small>${timeless ? '날짜' : clock(startMin(i))}</small>${
          columns.map((_date, d) => cell((offset + d) * perDay + i)).join('')}`).join('')}
      </div></div></div>
      ${showResults ? '<div class="slot-tip" role="status"></div>' : ''}
    </section>`;
  }

  function responsesCard() {
    const respondents = time.members.filter((member) => member.responded);
    return `<section class="time-card responses" aria-labelledby="responses-title">
      <div class="spread"><h2 id="responses-title">응답 현황</h2><b>${respondents.length} / ${time.headcount}명</b></div>
      ${bar(respondents.length, time.headcount)}
      <p class="people">${icon('people')}<b>응답</b><span>${names(respondents)}</span></p>
      <p class="people out">${icon('people')}<b>미응답</b><span>${names(time.members.filter((member) => !member.responded))}</span></p>
      ${time.deadlineAt ? `<div class="spread countdown">마감까지 <b>${countdown(remaining(time.deadlineAt))}</b></div>`
        : '<div class="spread countdown">마감 시간 <b>없음</b></div>'}
    </section>`;
  }

  function updateMine() {
    const total = schedule.querySelector('.my-total');
    const count = changes();
    if (total) {
      const days = new Set([...mine].map(day)).size;
      const none = responded && !count && !mine.size;
      const parts = none ? [`가능한 ${words.unit} 없음`]
        : timeless ? [`${days}일`] : [`${days}일`, `총 ${durationLabel(mine.size)}`];
      total.innerHTML = parts.map((part) => `<span>${part}</span>`).join('');
      total.setAttribute('aria-label', `${parts.join(', ')}, 응답 자세히 보기`);
      schedule.querySelector('.save-total').textContent = responded || mine.size ? parts.join(' · ') : '아직 응답하지 않았습니다.';
      schedule.querySelector('[data-answered]').hidden = !responded;
      const save = schedule.querySelector('[data-save]');
      // Saving without any slot answers that no time is possible.
      save.textContent = !editing ? '수정하기' : '저장하기';
      // When stacked, the edit button stands above the timetable and the save button below it.
      save.hidden = stacked.matches && !editing;
      const clear = schedule.querySelector('[data-clear]');
      if (clear) clear.disabled = !mine.size;
    }
  }

  function draw() {
    if (!panel.isConnected) return;
    const key = schedule.contains(document.activeElement) && document.activeElement.dataset.key;
    const scroll = schedule.querySelector('.grid-scroll')?.scrollLeft ?? 0;
    const list = stacked.matches && ranks && showResults && listing;
    const responses = showResults && recruiting && !list ? responsesCard() : '';
    const priority = showResults && ranks && (list || !stacked.matches) ? priorityCard() : '';
    const aside = responses + priority;
    const asideHtml = aside && `<aside>${aside}</aside>`;
    const side = leadCard() + asideHtml;
    if (!stacked.matches) schedule.innerHTML = gridSection() + (side ? `<div class="schedule-side">${side}</div>` : '');
    // In both views the card that sums up the view comes first, then the timetable.
    else if (!showResults) schedule.innerHTML = viewTabs() + leadCard() + gridSection();
    else schedule.innerHTML = leadCard() + viewTabs() + asideHtml + (list ? '' : gridSection());
    const gridScroll = schedule.querySelector('.grid-scroll');
    if (gridScroll) {
      gridScroll.scrollLeft = scroll;
      markMoreDates(gridScroll);
    }
    if (key) schedule.querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
    updateMine();
    if (gridScroll) bindGrid(schedule.querySelector('.slots'));
  }

  // A shadow at the right edge shows that more dates follow.
  function markMoreDates(scroller) {
    const mark = () => scroller.parentElement.classList.toggle('has-more',
      scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1);
    scroller.addEventListener('scroll', mark, { passive: true });
    new ResizeObserver(mark).observe(scroller);
  }

  function bindGrid(grid) {
    const slotAt = (target) => target.closest?.('.slot');
    grid.addEventListener('keydown', (event) => {
      const slot = slotAt(event.target);
      const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -perDay, ArrowRight: perDay }[event.key];
      if (!slot || !step) return;
      event.preventDefault();
      const index = Number(slot.dataset.index);
      if (['ArrowUp', 'ArrowDown'].includes(event.key) && day(index + step) !== day(index)) return;
      const next = grid.querySelector(`[data-index="${index + step}"]`);
      if (!next) return;
      slot.tabIndex = -1;
      next.tabIndex = 0;
      cursor = index + step;
      next.focus();
    });

    if (showResults) {
      const tip = schedule.querySelector('.slot-tip');
      const hide = () => tip.classList.remove('is-visible');
      const describe = ({ target }) => {
        const slot = slotAt(target);
        if (!slot) return;
        const { userIds } = time.slots[slot.dataset.index];
        tip.innerHTML = `<b>${slotLabel(Number(slot.dataset.index))} · ${userIds.length}명 가능</b>
          <p>가능: ${names(included(userIds))}</p><p>불가능: ${names(excluded(userIds))}</p>`;
        // Above the slot, or below it when the sticky header would cover the popup.
        const area = tip.parentElement.getBoundingClientRect();
        const box = slot.getBoundingClientRect();
        const header = (schedule.querySelector('.view-bar') ?? schedule.querySelector('.who') ?? document.querySelector('.masthead')).getBoundingClientRect().bottom;
        const above = box.top - tip.offsetHeight - 8;
        const left = box.left + box.width / 2 - tip.offsetWidth / 2 - area.left;
        tip.style.left = `${Math.max(0, Math.min(left, area.width - tip.offsetWidth))}px`;
        tip.style.top = `${(above < header ? box.bottom + 8 : above) - area.top}px`;
        tip.classList.add('is-visible');
      };
      for (const type of ['pointerover', 'focusin', 'click']) grid.addEventListener(type, describe);
      for (const type of ['pointerleave', 'focusout']) grid.addEventListener(type, hide);
      grid.parentElement.addEventListener('scroll', hide);
      grid.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') hide();
      });
      return;
    }

    if (!editing) return;

    let first;
    let base;
    let painting = false;
    let handled = false;
    let pressTimer;

    // Fills the block between the first and the current slot, so fast drags leave no gaps.
    function paint(last) {
      const days = [day(first), day(last)].sort((a, b) => a - b);
      const rows = [first % perDay, last % perDay].sort((a, b) => a - b);
      const on = !base.has(first);
      mine = new Set(base);
      for (let d = days[0]; d <= days[1]; d += 1) {
        for (let i = rows[0]; i <= rows[1]; i += 1) {
          const index = d * perDay + i;
          if (!on) mine.delete(index);
          else if (!isPast(index)) mine.add(index);
        }
      }
      for (const slot of grid.querySelectorAll('.slot')) {
        const pressed = String(mine.has(Number(slot.dataset.index)));
        if (slot.getAttribute('aria-pressed') !== pressed) slot.setAttribute('aria-pressed', pressed);
      }
      updateMine();
    }

    function start(index) {
      first = index;
      base = new Set(mine);
      handled = true;
      paint(index);
    }

    grid.addEventListener('pointerdown', (event) => {
      const slot = slotAt(event.target);
      clearTimeout(pressTimer);
      painting = false;
      handled = false;
      if (!slot || !event.isPrimary || event.button !== 0) return;
      const index = Number(slot.dataset.index);
      // On touch screens a plain swipe still scrolls the page; a long press starts painting.
      if (event.pointerType === 'touch') {
        pressTimer = setTimeout(() => {
          painting = true;
          start(index);
          navigator.vibrate?.(10);
        }, longPressMs);
        return;
      }
      grid.setPointerCapture(event.pointerId);
      painting = true;
      start(index);
    });
    grid.addEventListener('pointermove', (event) => {
      if (!painting) return;
      const slot = slotAt(document.elementFromPoint(event.clientX, event.clientY) ?? grid);
      if (slot && grid.contains(slot)) paint(Number(slot.dataset.index));
    });
    for (const type of ['pointerup', 'pointercancel']) {
      grid.addEventListener(type, () => {
        clearTimeout(pressTimer);
        painting = false;
      });
    }
    grid.addEventListener('touchmove', (event) => {
      if (painting) event.preventDefault();
    }, { passive: false });
    grid.addEventListener('contextmenu', (event) => {
      if (painting) event.preventDefault();
    });
    // Covers taps and the keyboard; a drag has already painted its slots.
    grid.addEventListener('click', (event) => {
      const slot = slotAt(event.target);
      if (slot && (!event.detail || !handled)) start(Number(slot.dataset.index));
      handled = false;
    });
  }

  // The buttons that change the whole meeting stand under its title, for the leader and its creator.
  function showManageButtons() {
    const buttons = document.createElement('div');
    buttons.className = 'manage-buttons';
    if (ranks) {
      buttons.innerHTML = `${recruiting ? '<button type="button" class="secondary" data-close-responses>모집 마감</button>' : ''}
        <button type="button" class="secondary danger" data-cancel>약속 취소</button>`;
    } else {
      buttons.innerHTML = '<button type="button" class="secondary danger" data-delete>삭제하기</button>';
    }
    // A new element each time drops the listener of the previous setup.
    buttons.addEventListener('click', handleClick);
    document.querySelector('#meeting-manage').replaceChildren(...(manager ? [buttons] : []));
  }

  async function handleClick({ target }) {
    const button = target.closest('button');
    if (!button || button.matches('.slot')) return;
    const { view, page } = button.dataset;
    if (button.matches('.my-total')) {
      ask({ title: `내가 응답한 ${words.unit}`, body: myRanges() });
    } else if ('save' in button.dataset || 'edit' in button.dataset) {
      if (editing && (changes() || !responded)) {
        askSave();
      } else {
        editing = !editing;
        draw();
      }
    } else if ('clear' in button.dataset) {
      mine.clear();
      draw();
    } else if (page) {
      offset += Number(page) * daysPerPage;
      draw();
    } else if (view) {
      showResults = view !== 'mine';
      if (showResults) listing = view === 'list';
      draw();
      if (!showResults) return;
      errorMessage.hidden = true;
      try {
        await load();
        // Redrawing the input grid would interrupt a drag.
        if (showResults) draw();
      } catch (error) {
        showError(errorMessage, error);
      }
    } else if ('choose' in button.dataset) {
      askConfirm();
    } else if ('closeResponses' in button.dataset) {
      ask({
        title: '응답을 마감하시겠습니까?', confirm: '마감', action: changeState('close'),
        body: `<p>${time.responseCount}/${time.headcount}명이 응답했습니다. 마감하면 다시 열 수 없습니다.</p>${
          changes() ? '<p class="error">저장하지 않은 응답은 사라집니다.</p>' : ''}`,
      });
    } else if ('cancel' in button.dataset) {
      ask({
        title: '약속을 취소하시겠습니까?', confirm: '약속 취소', danger: true, action: changeState('cancel'),
        body: '<p>취소하면 되돌릴 수 없어요. 기록은 남습니다.</p>',
      });
    } else if ('delete' in button.dataset) {
      ask({
        title: '약속을 삭제하시겠습니까?', confirm: '삭제', danger: true,
        body: `<p><b>${escapeHtml(context.meeting.title)}</b><br>응답과 식사 기록이 모두 삭제되고 되돌릴 수 없습니다.</p>`,
        async action() {
          await api(path, undefined, 'DELETE');
          location.replace(`/teams/${context.teamId}`);
        },
      });
    }
  }
  schedule.addEventListener('click', handleClick);
  showManageButtons();

  draw();
  if (pendingNotice) {
    const notice = panel.querySelector('.time-notice');
    notice.textContent = pendingNotice;
    notice.hidden = false;
    notice.focus();
    pendingNotice = '';
  }

  for (const query of [mobile, stacked]) query.addEventListener('change', draw, { signal: life.signal });
  // Links ask in the page, because some browsers block the move without showing their own question.
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[href]');
    if (!link || link.target || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!panel.isConnected || !changes()) return;
    event.preventDefault();
    ask({
      title: '저장하지 않고 나가시겠습니까?', confirm: '예',
      body: '<p>저장하지 않은 응답은 사라집니다.</p>',
      async action() {
        mine = new Set(saved);
        draw();
        location.assign(link.href);
      },
    });
  }, { signal: life.signal });
  addEventListener('beforeunload', (event) => {
    if (panel.isConnected && changes()) event.preventDefault();
  }, { signal: life.signal });
  let nextCheck = 0;
  const timer = setInterval(async () => {
    if (!panel.isConnected) {
      clearInterval(timer);
      life.abort();
      return;
    }
    if (!recruiting || !time.deadlineAt) return;
    const left = remaining(time.deadlineAt);
    const clockText = schedule.querySelector('.countdown b');
    if (clockText) clockText.textContent = countdown(left);
    // Repeats until the server reports the closed state, which replaces this panel.
    if (left || busy || Date.now() < nextCheck) return;
    nextCheck = Date.now() + deadlineRetryMs;
    try {
      await load();
      errorMessage.hidden = true;
    } catch (error) {
      showError(errorMessage, error);
    }
  }, 1000);
}
