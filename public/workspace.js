import { api } from './api.js';
import { lengthLabel, setupTime } from './meeting-time.js';
import { setupBoard } from './meeting-board.js';
import { setupCreateMeeting } from './meeting-create.js';
import { setupEditMeeting } from './meeting-edit.js';
import { capitalizeInvite, readInviteCode, withInvite } from './invite.js';
import { incomingInvite, session, setupNicknameCheck } from './site.js';
import { signupRules } from './signup-rules.js';

const view = document.querySelector('#view');
const pageError = document.querySelector('#page-error');
const stateNames = { RECRUITING: '모집 중', CLOSED: '마감', CONFIRMED: '확정', CANCELED: '취소' };
const stateOrder = Object.keys(stateNames);
const hourMs = 60 * 60 * 1000;

function showError(element, error) {
  if (error.code === 'AUTH_REQUIRED') {
    location.replace('/login');
    return;
  }
  element.textContent = error.code ? error.message : '요청을 처리할 수 없습니다. 잠시 후 다시 시도해 주세요.';
  element.hidden = false;
}

function showView(name) {
  const template = document.querySelector(`#${name}-view`);
  view.replaceChildren(template.content.cloneNode(true));
}

function bindForm(form, action) {
  const button = form.querySelector('button[type="submit"]');
  const errorMessage = form.querySelector('.error');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    errorMessage.hidden = true;
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (error) {
      showError(errorMessage, error);
      button.disabled = false;
    }
  });
}

function roleName(role) {
  return role === 'LEADER' ? '팀장' : '팀원';
}

function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

function showRole(chip, role) {
  chip.textContent = roleName(role);
  chip.dataset.role = role;
  return chip;
}

function showState(badge, state) {
  badge.replaceChildren(icon(state.toLowerCase()), stateNames[state]);
  badge.dataset.state = state;
  return badge;
}

function dayLabel(date) {
  const [, month, day] = date.split('-').map(Number);
  return `${month}/${day}(${'일월화수목금토'[new Date(`${date}T00:00:00Z`).getUTCDay()]})`;
}

// Meeting times are always shown in Korean time, whatever the device time zone is.
function confirmedLabel({ confirmedStartAt, durationMin, timeless }) {
  const start = new Date(Date.parse(confirmedStartAt) + 9 * hourMs);
  if (timeless) return dayLabel(start.toISOString().slice(0, 10));
  const end = new Date(start.getTime() + durationMin * 60 * 1000);
  const clock = (date) => date.toISOString().slice(11, 16);
  return `${dayLabel(start.toISOString().slice(0, 10))} ${clock(start)} ~ ${clock(end).replace('00:00', '24:00')}`;
}

function scheduleLabel(meeting) {
  if (meeting.confirmedStartAt) return confirmedLabel(meeting);
  const { dateStart, dateEnd, dates } = meeting;
  if (dates?.length > 3) return `${dayLabel(dates[0])} 외 ${dates.length - 1}일`;
  if (dates) return dates.map(dayLabel).join(', ');
  return dateStart === dateEnd ? dayLabel(dateStart) : `${dayLabel(dateStart)} ~ ${dayLabel(dateEnd)}`;
}

function remainingLabel(deadlineAt) {
  if (!deadlineAt) return '마감 시간 없음';
  const hours = Math.floor((Date.parse(deadlineAt) - Date.now()) / hourMs);
  if (hours >= 48) return `마감까지 ${Math.floor(hours / 24)}일`;
  return hours >= 1 ? `마감까지 ${hours}시간` : '곧 마감';
}

function sortMeetings(meetings) {
  return meetings.toSorted((a, b) =>
    stateOrder.indexOf(a.state) - stateOrder.indexOf(b.state) || b.id - a.id);
}

function fillList(id, items, render) {
  const list = document.getElementById(`${id}-list`);
  document.getElementById(`${id}-empty`).hidden = items.length !== 0;
  list.hidden = items.length === 0;
  list.replaceChildren(...items.map((item) => element('li', '', render(item))));
}

function bindDialogs() {
  for (const button of view.querySelectorAll('[data-open-dialog]')) {
    button.addEventListener('click', () => {
      document.getElementById(button.dataset.openDialog).showModal();
    });
  }
}

function configureSignup(form) {
  for (const [name, rule] of Object.entries(signupRules)) {
    const field = form.elements.namedItem(name);
    field.minLength = rule.minLength;
    field.maxLength = rule.maxLength;
    field.pattern = rule.pattern.source;
    document.getElementById(field.getAttribute('aria-describedby')).textContent = rule.hint;
  }

  const error = form.querySelector('.error');
  form.addEventListener('invalid', (event) => {
    event.preventDefault();
    const field = event.target;
    if (field !== form.querySelector('input:invalid')) return;
    form.querySelector('[aria-invalid="true"]')?.removeAttribute('aria-invalid');
    field.setAttribute('aria-invalid', 'true');
    error.textContent = signupRules[field.name].message;
    error.hidden = false;
    field.focus();
  }, true);
  form.addEventListener('input', ({ target }) => {
    if (target.getAttribute('aria-invalid') !== 'true') return;
    target.removeAttribute('aria-invalid');
    error.hidden = true;
  });
}

function renderAuth(mode) {
  showView(mode);
  const form = view.querySelector('form');
  if (mode === 'register') {
    configureSignup(form);
    setupNicknameCheck(form.elements.displayName);
  }
  if (incomingInvite) {
    const switchAuth = view.querySelector('.auth-switch a');
    switchAuth.href = withInvite(switchAuth.pathname, incomingInvite);
    const hint = document.createElement('p');
    hint.className = 'auth-invite-hint';
    hint.id = 'auth-invite-hint';
    hint.textContent = '계속하면 홈에서 초대받은 팀에 참여할 수 있습니다.';
    form.setAttribute('aria-describedby', hint.id);
    form.prepend(hint);
  }
  bindForm(form, async (data) => {
    await api(`/auth/${mode}`, data);
    const destination = mode === 'login' || incomingInvite ? '/' : '/teams';
    location.assign(withInvite(destination, incomingInvite));
  });
}

function teamCard({ team, meetings }) {
  const card = element('a', 'team-card');
  card.href = `/teams/${team.id}`;
  const facts = element('div', 'team-facts', showRole(element('span', 'role-chip'), team.role));
  if (team.memberCount) facts.append(element('span', 'team-size', icon('people'), `${team.memberCount}명`));
  const [meeting] = sortMeetings(meetings ?? []);
  const latest = element('p', 'team-latest');
  const info = element('p', 'team-info');
  if (meeting) {
    latest.append(meeting.title);
    if (meeting.myResponded) latest.append(element('span', 'responded', icon('check'), '응답 완료'));
    info.append(
      showState(element('span', 'badge'), meeting.state),
      meeting.confirmedStartAt ? confirmedLabel(meeting)
        : `${meeting.responseCount}/${meeting.memberCount}명 응답`,
    );
  } else if (!meetings) {
    latest.append('약속을 불러오지 못했습니다.');
  } else {
    latest.append('예정된 약속이 없습니다.');
    info.append('첫 약속을 만들어 보세요.');
  }
  card.append(element('strong', '', team.name), facts, latest, info);
  return card;
}

async function renderTeams(user) {
  const { teams } = await api('/teams');
  // A team whose details fail to load still gets a card that links to it.
  const details = await Promise.all(teams.map((team) => api(`/teams/${team.id}`).catch(() => ({ team }))));
  showView('teams');
  document.querySelector('#greeting-name').textContent = user.displayName;
  fillList('teams', details, teamCard);
  bindDialogs();
  bindForm(document.querySelector('#create-team'), async (data) => {
    const { team } = await api('/teams', data);
    location.assign(`/teams/${team.id}`);
  });
  capitalizeInvite(document.querySelector('#join-team').elements.inviteCode);
  bindForm(document.querySelector('#join-team'), async ({ inviteCode }) => {
    const { team } = await api('/teams/join', { inviteCode: readInviteCode(inviteCode) ?? inviteCode });
    location.assign(`/teams/${team.id}`);
  });
}

function meetingRow(teamPath, meeting) {
  const row = element('a', 'meeting-row');
  row.href = `${teamPath}/meetings/${meeting.id}`;
  const progress = {
    RECRUITING: () => remainingLabel(meeting.deadlineAt),
    CLOSED: () => '확정 대기',
    CONFIRMED: () => '',
    CANCELED: () => '취소됨',
  }[meeting.state]();
  const details = [
    progress, `${meeting.responseCount}/${meeting.memberCount}명 응답`,
    meeting.participating ? meeting.myResponded && '응답 완료' : '참여 대상 아님',
  ].filter(Boolean);
  row.append(
    element('strong', '', meeting.title),
    element('span', 'meeting-when', scheduleLabel(meeting)),
    element('small', '', details.join(' · ')),
    showState(element('span', 'badge'), meeting.state),
  );
  return row;
}

function showInvite(inviteCode) {
  document.querySelector('#invite-code').value = inviteCode;
  document.querySelector('#invite-link').value = new URL(withInvite('/', inviteCode), location.origin).href;
}

// Browsers offer navigator.clipboard only over HTTPS. The older command copies the selected text.
async function copyFrom(input) {
  try {
    await navigator.clipboard.writeText(input.value);
    return true;
  } catch {
    input.focus();
    input.select();
    input.setSelectionRange(0, input.value.length);
    const copied = document.execCommand?.('copy') ?? false;
    if (copied) input.setSelectionRange(0, 0);
    return copied;
  }
}

function setupInvite() {
  const status = document.querySelector('#copy-status');
  for (const button of view.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      const input = document.getElementById(button.dataset.copy);
      const label = button.dataset.copy === 'invite-code' ? '초대 코드' : '초대 링크';
      if (await copyFrom(input)) {
        button.focus();
        status.textContent = `${label}를 복사했습니다.`;
      } else {
        status.textContent = `선택된 ${label}를 복사해 주세요.`;
      }
    });
  }
}

// The create form lives on the team page under #new, so the browser's back button closes it.
function setupCreate(context) {
  const detail = document.querySelector('#team-detail');
  const container = document.querySelector('#create-meeting');
  const close = () => { location.hash = ''; };

  async function show() {
    const open = location.hash === '#new';
    detail.hidden = open;
    container.hidden = !open;
    // Each opening gets its own element, so a late result of an earlier one stays invisible.
    const form = element('div');
    container.replaceChildren(form);
    scrollTo(0, 0);
    if (!open) return;
    try {
      await setupCreateMeeting(form, { ...context, close });
    } catch (error) {
      const alert = element('p', 'error');
      alert.setAttribute('role', 'alert');
      form.replaceChildren(alert);
      showError(alert, error);
    }
  }

  addEventListener('hashchange', show);
  if (location.hash === '#new') show();
}

// Returns a function that asks before the given member is removed from the team.
function setupRemoveMember(teamPath, refresh) {
  const dialog = document.querySelector('#remove-member-dialog');
  const form = dialog.querySelector('#remove-member');
  const submit = form.querySelector('[type="submit"]');
  let target;
  form.querySelector('[type="button"]').addEventListener('click', () => dialog.close());
  bindForm(form, async () => {
    try {
      await api(`${teamPath}/members/${target.id}`, undefined, 'DELETE');
    } catch (error) {
      // Removed in another window meanwhile, so only the list is out of date.
      if (error.code !== 'MEMBER_NOT_FOUND') throw error;
    }
    await refresh();
    dialog.close();
    document.querySelector('#members-dialog').focus();
  });
  return (member) => {
    target = member;
    dialog.querySelector('h2').textContent = `${member.displayName}님을 내보내시겠습니까?`;
    form.querySelector('.error').hidden = true;
    submit.disabled = false;
    dialog.showModal();
  };
}

// Returns a function that asks before the leader role goes to the given member.
function setupTransferLeader(teamPath) {
  const dialog = document.querySelector('#transfer-leader-dialog');
  const form = dialog.querySelector('#transfer-leader');
  const submit = form.querySelector('[type="submit"]');
  let target;
  form.querySelector('[type="button"]').addEventListener('click', () => dialog.close());
  bindForm(form, async () => {
    await api(`${teamPath}/leader`, { userId: target.id });
    location.reload();
  });
  return (member) => {
    target = member;
    dialog.querySelector('h2').textContent = `${member.displayName}님에게 팀장을 넘기시겠습니까?`;
    form.querySelector('.error').hidden = true;
    submit.disabled = false;
    dialog.showModal();
  };
}

function setupLeaveTeam(teamPath) {
  const dialog = document.querySelector('#leave-team-dialog');
  const form = dialog.querySelector('#leave-team');
  form.querySelector('[type="button"]').addEventListener('click', () => dialog.close());
  bindForm(form, async () => {
    await api(`${teamPath}/leave`, undefined, 'POST');
    location.replace('/teams');
  });
}

async function renderTeam(teamId, user) {
  const { team, members, meetings } = await api(`/teams/${teamId}`);
  const path = `/teams/${team.id}`;
  showView('team');
  document.querySelector('#team-name').textContent = team.name;
  showRole(document.querySelector('#team-role'), team.role);
  document.querySelector('#members-heading').textContent = '팀원';
  document.querySelector('#board-link').href = `${path}/board`;
  document.querySelector('#meetings-empty').textContent = '첫 약속을 만들어 보세요.';
  const leads = team.role === 'LEADER';
  const askRemoval = leads && setupRemoveMember(path, async () => {
    const next = await api(path);
    // The create form shares these objects.
    Object.assign(team, next.team);
    members.splice(0, Infinity, ...next.members);
    showTeam(next.meetings);
  });

  const askTransfer = leads && setupTransferLeader(path);

  function memberRow(member) {
    const row = element('li', '',
      element('span', 'member-name', member.displayName + (member.id === user.id ? ' (나)' : '')));
    if (leads && member.role !== 'LEADER') {
      const transfer = element('button', 'member-transfer', '팀장 위임');
      transfer.type = 'button';
      transfer.setAttribute('aria-label', `${member.displayName}님에게 팀장 위임`);
      transfer.setAttribute('aria-haspopup', 'dialog');
      transfer.addEventListener('click', () => askTransfer(member));
      row.append(transfer);
      const remove = element('button', 'member-remove', '내보내기');
      remove.type = 'button';
      remove.setAttribute('aria-label', `${member.displayName}님 내보내기`);
      remove.setAttribute('aria-haspopup', 'dialog');
      remove.addEventListener('click', () => askRemoval(member));
      row.append(remove);
    }
    row.append(showRole(element('span', 'role-chip'), member.role));
    return row;
  }

  // The parts that change when a member leaves the team.
  function showTeam(rows) {
    document.querySelector('#member-count').textContent = `${team.memberCount}명`;
    document.querySelector('#show-members').setAttribute('aria-label', `팀원 ${team.memberCount}명 목록 보기`);
    document.querySelector('#members-list').replaceChildren(...members.map(memberRow));
    fillList('meetings', sortMeetings(rows), (meeting) => meetingRow(path, meeting));
    showInvite(team.inviteCode);
  }

  document.querySelector('#members-list').classList.toggle('can-remove', leads);
  showTeam(meetings);
  bindDialogs();
  setupInvite();

  setupCreate({ path, teamId: team.id, team, members, role: team.role, userId: user.id, showError });

  if (!leads) {
    for (const action of view.querySelectorAll('[data-member]')) action.hidden = false;
    setupLeaveTeam(path);
    return;
  }
  for (const action of view.querySelectorAll('[data-leader]')) action.hidden = false;
  const editForm = document.querySelector('#edit-team');
  editForm.elements.name.value = team.name;
  bindForm(editForm, async (data) => {
    await api(path, data, 'PATCH');
    location.reload();
  });
  document.querySelector('#delete-team-name').textContent = team.name;
  bindForm(document.querySelector('#delete-team'), async () => {
    await api(path, undefined, 'DELETE');
    location.replace('/teams');
  });
}

function setupMeetingView(context) {
  document.querySelector('#team-link').href = `/teams/${context.teamId}`;

  return async function show() {
    // A new element drops the listeners and late responses of the previous setup.
    const previous = document.querySelector('#meeting-panel');
    const panel = previous.cloneNode(false);
    panel.style.minHeight = `${previous.offsetHeight}px`;
    previous.replaceWith(panel);
    try {
      await setupTime(panel, context);
    } catch (error) {
      if (!panel.isConnected) return;
      const alert = element('p', 'error');
      alert.setAttribute('role', 'alert');
      panel.replaceChildren(alert);
      document.querySelector('#meeting-manage').replaceChildren();
      showError(alert, error);
    } finally {
      panel.style.minHeight = '';
    }
  };
}

function showMeetingHead({ path, meeting, canManage }) {
  document.querySelector('#edit-meeting').hidden = !canManage || meeting.state === 'CANCELED';
  const mealLink = document.querySelector('#meal-link');
  mealLink.hidden = meeting.state === 'CANCELED';
  mealLink.href = `${path}/meal`;
  document.querySelector('#meeting-title').textContent = meeting.title;
  showState(document.querySelector('#meeting-state'), meeting.state);
  document.querySelector('#meeting-dates').textContent =
    meeting.timeless ? scheduleLabel(meeting) : `${scheduleLabel(meeting)} · ${lengthLabel(meeting.durationMin)}`;
}

async function renderBoard(teamId, user) {
  const { team, members } = await api(`/teams/${teamId}`);
  showView('board');
  await setupBoard(document.querySelector('#board'), {
    path: `/teams/${team.id}`, team, members, userId: user.id, showError,
  });
}

async function renderMeeting(teamId, meetingId, user) {
  const path = `/teams/${teamId}/meetings/${meetingId}`;
  const { meeting, members, canManage } = await api(path);
  showView('meeting');
  const context = {
    path, teamId: meeting.teamId, meetingId: meeting.id, meeting, members, canManage, userId: user.id, showError,
  };
  const showPanel = setupMeetingView(context);
  async function refreshHead() {
    const latest = await api(path);
    Object.assign(context, { meeting: latest.meeting, members: latest.members, canManage: latest.canManage });
    showMeetingHead(context);
  }
  context.refreshMeeting = async () => {
    await refreshHead();
    await showPanel();
  };
  setupEditMeeting(context, async () => {
    await refreshHead();
    document.title = `${context.meeting.title} | DO Eat`;
    await context.updateTime?.();
  });
  showMeetingHead(context);
  await showPanel();
}

async function init() {
  const [, section, teamId, resource, meetingId] = location.pathname.split('/');
  const page = section.toLowerCase();
  if (page === 'login' || page === 'register') {
    renderAuth(page);
    return;
  }

  const { user } = await session;

  if (meetingId) await renderMeeting(teamId, meetingId, user);
  else if (resource === 'board') await renderBoard(teamId, user);
  else if (teamId) await renderTeam(teamId, user);
  else await renderTeams(user);
}

try {
  try {
    await init();
  } catch (error) {
    // Never a member, or removed from the team by the leader.
    if (error.code !== 'TEAM_FORBIDDEN') throw error;
    showView('no-team');
  }
  const heading = view.querySelector('h1');
  if (heading) document.title = `${heading.dataset.pageTitle ?? heading.textContent} | DO Eat`;
} catch (error) {
  showError(pageError, error);
} finally {
  view.setAttribute('aria-busy', 'false');
}
