import { api } from './api.js';
import { readInviteCode, withInvite } from './invite.js';
import { signupRules } from './signup-rules.js';

const accountLink = document.querySelector('#account-link');
const accountMenu = document.querySelector('#account-menu');
const accountSummary = accountMenu.querySelector('summary');
const logout = document.querySelector('#logout');
const logoutError = document.querySelector('#logout-error');
const loginDialog = document.querySelector('#login-dialog');
const loginLink = loginDialog.querySelector('a');
const teamTriggers = document.querySelectorAll('[data-team-trigger]');
const meetingsDialog = document.querySelector('#meetings-dialog');
const meetingsButton = document.querySelector('[data-dialog="meetings"]');
const meetingsPopover = document.querySelector('#meetings-popover');
const meetingsStatus = document.querySelector('#meetings-status');
const meetingsTeams = document.querySelector('#meetings-teams');
export const incomingInvite = readInviteCode(new URLSearchParams(location.search).get('invite'));
let meetingRequest = 0;

addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});

for (const link of [accountLink, loginLink]) link.href = withInvite('/login', incomingInvite);
if (incomingInvite) {
  for (const link of document.querySelectorAll('a[href="/food-picker"], .header-wordmark')) {
    link.href = withInvite(link.getAttribute('href'), incomingInvite);
  }
}

// The browser gives the focus to the first control of an opened dialog. Unless it is a text field, the dialog takes it,
// so no button looks chosen.
const typingField = 'textarea:not([readonly]), input:not([readonly], [type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"], [type="range"], [type="color"], [type="file"])';
document.addEventListener('toggle', ({ target, newState }) => {
  if (target.localName !== 'dialog' || newState !== 'open') return;
  const focused = document.activeElement;
  if (!focused || focused === target || !target.contains(focused) || focused.matches(typingField)) return;
  target.tabIndex = -1;
  target.focus();
}, true);

// A tap beside an open dialog closes it. The press must start there too, so selecting text outwards keeps it open.
let pressedDialog;
function isOnBackdrop({ target, clientX, clientY }) {
  if (target.localName !== 'dialog' || !target.open) return false;
  const { left, right, top, bottom } = target.getBoundingClientRect();
  return clientX < left || clientX > right || clientY < top || clientY > bottom;
}
function closeFromBackdrop(event) {
  if (!isOnBackdrop(event)) return;
  // Like Escape, so a dialog that is saving can refuse.
  if (event.target.dispatchEvent(new Event('cancel', { cancelable: true }))) event.target.close();
}
document.addEventListener('pointerdown', (event) => {
  pressedDialog?.removeEventListener('click', closeFromBackdrop);
  pressedDialog = isOnBackdrop(event) ? event.target : undefined;
  // iOS Safari sends clicks only to elements with their own listener, not up to the document.
  pressedDialog?.addEventListener('click', closeFromBackdrop);
}, true);

for (const button of document.querySelectorAll('[data-policy]')) {
  button.addEventListener('click', () => document.getElementById(button.dataset.policy).showModal());
}

export const session = api('/me');
const signedIn = session.then(({ user }) => {
  document.querySelector('#display-name').textContent = user.displayName;
  document.querySelector('#account-username').textContent = user.username;
  accountLink.hidden = true;
  accountMenu.hidden = false;
  return true;
}).catch(() => false);

logout.addEventListener('click', async () => {
  logout.disabled = true;
  logoutError.hidden = true;
  try {
    await api('/auth/logout', {});
    location.assign('/');
  } catch (error) {
    logoutError.textContent = error.code ? error.message : '로그아웃할 수 없습니다. 다시 시도해 주세요.';
    logoutError.hidden = false;
    logout.disabled = false;
  }
});

// Tells before saving whether a nickname is free.
export function setupNicknameCheck(field) {
  const status = field.form.querySelector('.nickname-status');
  let request = 0;
  const show = (message = '', available = false) => {
    request += 1;
    status.textContent = message;
    status.classList.toggle('is-free', available);
  };
  field.addEventListener('input', () => show());
  field.form.addEventListener('submit', () => show());
  field.form.querySelector('.nickname-check').addEventListener('click', async () => {
    const displayName = field.value;
    if (!signupRules.displayName.pattern.test(displayName)) {
      show(signupRules.displayName.message);
      return;
    }
    show();
    const current = request;
    let result;
    try {
      const { available } = await api(`/auth/nickname?${new URLSearchParams({ displayName })}`);
      result = [available ? '사용할 수 있는 닉네임입니다.' : '이미 사용 중인 닉네임입니다.', available];
    } catch (error) {
      result = [error.code ? error.message : '닉네임을 확인할 수 없습니다. 다시 시도해 주세요.'];
    }
    // A later check, an edit or a submission makes this answer out of date.
    if (current === request) show(...result);
  });
  return show;
}

const nicknameDialog = document.querySelector('#nickname-dialog');
const nicknameForm = document.querySelector('#nickname-form');
const nickname = document.querySelector('#nickname');
const nicknameError = document.querySelector('#nickname-error');
nickname.maxLength = signupRules.displayName.maxLength;
document.querySelector('#nickname-hint').textContent = signupRules.displayName.hint;

const showNicknameStatus = setupNicknameCheck(nickname);

function showNicknameError(message = '') {
  nicknameError.textContent = message;
  nicknameError.hidden = !message;
  nickname.setAttribute('aria-invalid', String(Boolean(message)));
  if (message) nickname.focus();
}

document.querySelector('#edit-nickname').addEventListener('click', () => {
  accountMenu.open = false;
  nickname.value = document.querySelector('#display-name').textContent;
  showNicknameError();
  showNicknameStatus();
  nicknameDialog.showModal();
});
nickname.addEventListener('input', () => showNicknameError());
nicknameForm.querySelector('.nickname-check').addEventListener('click', () => showNicknameError());
nicknameForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const save = nicknameForm.querySelector('[type="submit"]');
  if (save.disabled) return;
  if (!signupRules.displayName.pattern.test(nickname.value)) {
    showNicknameError(signupRules.displayName.message);
    return;
  }
  save.disabled = true;
  try {
    const { user } = await api('/me', { displayName: nickname.value }, 'PATCH');
    document.querySelector('#display-name').textContent = user.displayName;
    nicknameDialog.close();
    // Team pages also show the name in lists. The roulette keeps its menus without a reload.
    if (/^\/teams(\/|$)/.test(location.pathname)) location.reload();
  } catch (error) {
    showNicknameError(error.code ? error.message : '닉네임을 바꿀 수 없습니다. 다시 시도해 주세요.');
  } finally {
    save.disabled = false;
  }
});

export function askLogin(message, href = withInvite('/login', incomingInvite)) {
  loginLink.href = href;
  loginDialog.querySelector('#login-dialog-message').textContent = message;
  loginDialog.showModal();
}

for (const button of teamTriggers) {
  button.addEventListener('click', async () => {
    if (!await signedIn) {
      if (!document.querySelector('dialog[open]')) askLogin(button.dataset.loginMessage);
    } else if (location.pathname !== '/teams') {
      location.assign('/teams');
    }
  });
}
// A mouse opens the menu by pointing at it. Touch and keyboard still use the button.
let menuTimer;
accountMenu.addEventListener('pointerenter', ({ pointerType }) => {
  if (pointerType !== 'mouse') return;
  clearTimeout(menuTimer);
  accountMenu.open = true;
});
accountMenu.addEventListener('pointerleave', ({ pointerType }) => {
  if (pointerType !== 'mouse') return;
  // Leaves time to cross the gap between the button and the menu.
  menuTimer = setTimeout(() => { accountMenu.open = false; }, 250);
});
accountSummary.addEventListener('click', (event) => {
  // The menu is already open under a mouse, so a click must not close it.
  if (event.pointerType === 'mouse' && accountMenu.open) event.preventDefault();
});
document.addEventListener('click', (event) => {
  if (!accountMenu.contains(event.target)) accountMenu.open = false;
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  if (accountMenu.open) {
    accountMenu.open = false;
    accountSummary.focus({ preventScroll: true });
  }
});

if (/^\/teams(\/|$)/.test(location.pathname)) {
  const current = /\/board\/?$/.test(location.pathname) ? meetingsButton
    : document.querySelector('.masthead [data-team-trigger]');
  current.setAttribute('aria-current', 'true');
}

function showMeetingsDialog(message, link) {
  meetingsStatus.textContent = message;
  meetingsTeams.hidden = link !== meetingsTeams;
  meetingsDialog.showModal();
}

// Opening it from its own button keeps a second click from closing and reopening the list.
meetingsButton.popoverTargetElement = meetingsPopover;
meetingsButton.addEventListener('click', async (event) => {
  event.preventDefault();
  const request = ++meetingRequest;
  if (meetingsPopover.matches(':popover-open')) {
    meetingsPopover.hidePopover();
    return;
  }
  try {
    const { teams } = await api('/teams');
    if (request !== meetingRequest || document.querySelector('dialog[open]')) return;
    if (teams.length === 0) {
      showMeetingsDialog('아직 소속된 팀이 없습니다.\n팀을 만들거나 초대 코드로 참여해 주세요.', meetingsTeams);
      return;
    }
    meetingsPopover.replaceChildren(...teams.map((team) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `/teams/${team.id}/board`;
      link.textContent = team.name;
      item.append(link);
      return item;
    }));
    meetingsPopover.showPopover({ source: meetingsButton });
  } catch (error) {
    if (request !== meetingRequest || document.querySelector('dialog[open]')) return;
    if (error.code === 'AUTH_REQUIRED') askLogin('게시판을 보려면 로그인이 필요합니다.');
    else showMeetingsDialog('게시판을 불러올 수 없습니다. 잠시 후 다시 시도해 주세요.');
  }
});
