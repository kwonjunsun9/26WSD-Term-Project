import { api } from './api.js';
import { kinds, latestDeadline, monthCalendar, timeWheel } from './meeting-create.js';
import { clock, dateLabel, seoulTime } from './meeting-time.js';

const minutesOf = (value) => Number(value.slice(11, 13)) * 60 + Number(value.slice(14));

// Draws the deadline fields and returns a function that reads them.
// It gives undefined for an unchanged deadline, null for none, and throws on a wrong one.
function deadlineFields(container, meeting) {
  const now = seoulTime(Date.now());
  const today = now.slice(0, 10);
  // Once the first date has passed, the later dates can still be answered.
  const firstLimit = latestDeadline(meeting.dateStart, meeting);
  const limit = firstLimit > now ? firstLimit : latestDeadline(meeting.dateEnd, meeting);
  const before = meeting.deadlineAt && seoulTime(Date.parse(meeting.deadlineAt));
  let value = before || limit;

  container.innerHTML = `
    <h3>언제까지 응답할까요?</h3>
    <label class="check-card check-row"><span>마감 시간 없이 여유롭게 응답을 받을래요.</span><input type="checkbox"${before ? '' : ' checked'}></label>
    <button type="button" class="deadline-field" aria-expanded="false" aria-controls="edit-deadline-picker"></button>
    <div id="edit-deadline-picker" class="deadline-picker" hidden>
      <div data-calendar></div>
      <div class="time-wheels"><div><small>마감 시각</small><div class="time-wheel" role="spinbutton" tabindex="0" aria-label="마감 시각"></div></div></div>
    </div>
    <small>${dateLabel(limit.slice(0, 10))} ${limit.slice(11)}까지 마감할 수 있어요.</small>`;
  const field = container.querySelector('.deadline-field');
  const picker = container.querySelector('.deadline-picker');
  const help = container.querySelector(':scope > small');
  const none = container.querySelector('input');

  function draw() {
    field.textContent = `${dateLabel(value.slice(0, 10))} ${value.slice(11)}`;
    field.hidden = none.checked;
    help.hidden = none.checked;
    if (none.checked) picker.hidden = true;
    field.setAttribute('aria-expanded', String(!picker.hidden));
  }
  const calendar = monthCalendar(container.querySelector('[data-calendar]'), {
    today,
    month: value.slice(0, 7),
    isEnabled: (date) => date >= today && date <= limit.slice(0, 10),
    isSelected: (date) => date === value.slice(0, 10),
    onPick(date) {
      value = `${date}T${value.slice(11)}`;
      calendar.draw();
      draw();
    },
  });
  // The list has half hours only. Another time stays until the user turns the list.
  const restore = timeWheel(container.querySelector('.time-wheel'), {
    from: 0,
    to: 1410,
    value: Math.floor(minutesOf(value) / 30) * 30,
    onChange(minutes) {
      value = `${value.slice(0, 10)}T${clock(minutes)}`;
      draw();
    },
  });
  field.addEventListener('click', () => {
    picker.hidden = !picker.hidden;
    draw();
    if (!picker.hidden) restore();
  });
  none.addEventListener('change', draw);
  draw();

  return () => {
    if (none.checked) return before ? null : undefined;
    if (value === before) return undefined;
    if (value <= seoulTime(Date.now())) throw new Error('지금 이후의 시간을 선택해 주세요.');
    if (value > limit) throw new Error(`응답 마감은 ${dateLabel(limit.slice(0, 10))} ${limit.slice(11)}까지만 정할 수 있어요.`);
    return `${value}:00+09:00`;
  };
}

export function setupEditMeeting(context, refresh) {
  const dialog = document.querySelector('#edit-meeting-dialog');
  const form = dialog.querySelector('#edit-meeting-form');
  const container = form.querySelector('#edit-deadline');
  const submit = form.querySelector('[type="submit"]');
  const closeButton = dialog.querySelector('.dialog-x');
  const message = form.querySelector('.error');
  const pills = form.querySelector('.pills');
  let readDeadline;
  let kind;

  pills.innerHTML = Object.entries(kinds).map(([value, name]) =>
    `<button type="button" data-kind="${value}">${name}</button>`).join('');
  function drawKind() {
    for (const button of pills.children) button.setAttribute('aria-pressed', String(button.dataset.kind === kind));
  }
  pills.addEventListener('click', ({ target }) => {
    if (!target.dataset.kind) return;
    kind = kind === target.dataset.kind ? null : target.dataset.kind;
    drawKind();
  });

  document.querySelector('#edit-meeting').addEventListener('click', () => {
    const { meeting } = context;
    form.elements.title.value = meeting.title;
    kind = meeting.kind;
    drawKind();
    message.hidden = true;
    container.hidden = meeting.state !== 'RECRUITING';
    dialog.querySelector('#edit-note').textContent = container.hidden
      ? '종류와 이름만 수정할 수 있습니다.' : '종류, 이름, 마감 시간만 수정할 수 있습니다.';
    container.replaceChildren();
    readDeadline = container.hidden ? () => undefined : deadlineFields(container, meeting);
    dialog.showModal();
  });
  // A save in progress keeps the dialog open.
  dialog.addEventListener('cancel', (event) => {
    if (submit.disabled) event.preventDefault();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    message.hidden = true;
    let deadlineAt;
    try {
      deadlineAt = readDeadline();
    } catch (error) {
      message.textContent = error.message;
      message.hidden = false;
      return;
    }
    submit.disabled = true;
    closeButton.disabled = true;
    try {
      await api(context.path, { title: form.elements.title.value, kind, deadlineAt }, 'PATCH');
      await refresh();
      dialog.close();
    } catch (error) {
      context.showError(message, error);
    } finally {
      submit.disabled = false;
      closeButton.disabled = false;
    }
  });
}
