import { api } from './api.js';
import { readInviteCode, withInvite } from './invite.js';

const accountLink = document.querySelector('#account-link');
const teamNotice = document.querySelector('#team-notice');
const teamTriggers = document.querySelectorAll('[data-team-trigger]');
const inviteForm = document.querySelector('#invite-form');
const invite = inviteForm.elements.invite;
const joinButton = inviteForm.querySelector('[type="submit"]');
const clearInvite = document.querySelector('#clear-invite');
const joinStatus = document.querySelector('#join-status');
const meetingsDialog = document.querySelector('#meetings-dialog');
const teamField = document.querySelector('#meetings-team-field');
const teamSelect = document.querySelector('#meetings-team');
const meetingsStatus = document.querySelector('#meetings-status');
const meetingsList = document.querySelector('#home-meetings-list');
const meetingsLogin = document.querySelector('#meetings-login');
const meetingsTeams = document.querySelector('#meetings-teams');
const incomingInvite = readInviteCode(new URLSearchParams(location.search).get('invite'));
let noticeTrigger;
let meetingRequest = 0;

addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});

const theme = document.querySelector('#theme');
const root = document.documentElement;

function setTheme(dark) {
  root.toggleAttribute('data-dark', dark);
  theme.setAttribute('aria-pressed', String(dark));
}

try {
  setTheme(localStorage.getItem('do-eat-theme') === 'dark');
} catch {
  // Theme switching still works when browser storage is unavailable.
}
theme.addEventListener('click', () => {
  const dark = !root.hasAttribute('data-dark');
  setTheme(dark);
  try {
    localStorage.setItem('do-eat-theme', dark ? 'dark' : 'light');
  } catch {
    // Keep the chosen theme for the current page.
  }
});

for (const link of [accountLink, teamNotice.querySelector('a'), meetingsLogin]) {
  link.href = withInvite('/login', incomingInvite);
}
const signedIn = api('/me').then(() => {
  accountLink.href = '/teams';
  accountLink.setAttribute('aria-label', '내 팀');
  accountLink.querySelector('.account-text').textContent = '내 팀';
  return true;
}).catch(() => false);

function showTeamNotice(open) {
  teamNotice.hidden = !open;
  teamTriggers.forEach((button) => button.setAttribute('aria-expanded', String(open)));
}

for (const button of teamTriggers) {
  button.addEventListener('click', async () => {
    if (await signedIn) {
      location.assign('/teams');
      return;
    }
    const open = teamNotice.hidden || noticeTrigger !== button;
    noticeTrigger = button;
    showTeamNotice(open);
    if (open) teamNotice.focus();
  });
}
document.addEventListener('click', (event) => {
  if (!teamNotice.hidden && !teamNotice.contains(event.target) &&
      !event.target.closest('[data-team-trigger], dialog')) showTeamNotice(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !teamNotice.hidden && !document.querySelector('dialog[open]')) {
    showTeamNotice(false);
    noticeTrigger.focus();
  }
});

function updateInviteInput() {
  clearInvite.hidden = !invite.value;
  invite.removeAttribute('aria-invalid');
  joinStatus.textContent = '';
}

function showInviteError(message) {
  invite.setAttribute('aria-invalid', 'true');
  joinStatus.textContent = message;
  invite.focus();
}

if (incomingInvite) {
  invite.value = incomingInvite;
  clearInvite.hidden = false;
  joinStatus.textContent = '초대 코드가 입력됐어요. 참여하기를 눌러 주세요.';
}
invite.addEventListener('input', updateInviteInput);
clearInvite.addEventListener('click', () => {
  invite.value = '';
  updateInviteInput();
  invite.focus();
});
invite.addEventListener('invalid', (event) => {
  event.preventDefault();
  showInviteError('공유받은 초대 코드나 링크를 입력해 주세요.');
});
inviteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (joinButton.disabled) return;
  const inviteCode = readInviteCode(invite.value);
  if (!inviteCode) {
    showInviteError('초대 코드 24자리 또는 공유받은 링크를 입력해 주세요.');
    return;
  }

  joinButton.disabled = true;
  joinStatus.textContent = '초대를 확인하는 중입니다.';
  try {
    const { team } = await api('/teams/join', { inviteCode });
    location.assign(`/teams/${team.id}`);
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') {
      location.assign(withInvite('/login', inviteCode));
      return;
    }
    if (error.code === 'INVITE_NOT_FOUND') showInviteError(error.message);
    else joinStatus.textContent = error.code ? error.message : '팀에 참여할 수 없습니다. 다시 시도해 주세요.';
    joinButton.disabled = false;
  }
});

const roulette = document.querySelector('#roulette-dialog');
const wheel = roulette.querySelector('.disk');
const dishes = wheel.querySelectorAll('.dish');
const spin = document.querySelector('#spin');
const result = document.querySelector('#result');
let rotation = 0;
for (const button of document.querySelectorAll('[data-dialog="roulette"]')) {
  button.addEventListener('click', () => roulette.showModal());
}
spin.addEventListener('click', () => {
  spin.disabled = true;
  const choice = Math.floor(Math.random() * dishes.length);
  const offset = (360 - choice * 360 / dishes.length) % 360;
  rotation += 1080 + (offset - rotation % 360 + 360) % 360;
  wheel.style.transform = `rotate(${rotation}deg)`;
  setTimeout(() => {
    result.textContent = `오늘의 메뉴는 ${dishes[choice].textContent}!`;
    spin.disabled = false;
  }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1400);
});

function showMeetingsError(error) {
  if (error.code === 'AUTH_REQUIRED') {
    meetingsStatus.textContent = '회의를 보려면 로그인해 주세요.';
    meetingsLogin.hidden = false;
    meetingsTeams.hidden = true;
    teamField.hidden = true;
  } else {
    meetingsStatus.textContent = '회의를 불러올 수 없습니다. 다시 시도해 주세요.';
  }
}

async function loadMeetings() {
  const request = ++meetingRequest;
  const teamPath = `/teams/${teamSelect.value}`;
  meetingsList.hidden = true;
  meetingsList.replaceChildren();
  meetingsStatus.textContent = '회의를 불러오는 중입니다.';
  try {
    const { meetings } = await api(teamPath);
    if (request !== meetingRequest || !meetingsDialog.open) return;
    for (const meeting of meetings) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `${teamPath}/meetings/${meeting.id}`;
      link.textContent = meeting.title;
      item.append(link);
      meetingsList.append(item);
    }
    meetingsList.hidden = meetings.length === 0;
    meetingsStatus.textContent = meetings.length ? '' : '이 팀에 등록된 회의가 없습니다.';
  } catch (error) {
    if (request === meetingRequest && meetingsDialog.open) showMeetingsError(error);
  }
}

teamSelect.addEventListener('change', loadMeetings);
document.querySelector('[data-dialog="meetings"]').addEventListener('click', async () => {
  const request = ++meetingRequest;
  teamField.hidden = true;
  meetingsList.hidden = true;
  meetingsLogin.hidden = true;
  meetingsTeams.hidden = true;
  meetingsStatus.textContent = '내 팀을 불러오는 중입니다.';
  meetingsDialog.showModal();
  try {
    const { teams } = await api('/teams');
    if (request !== meetingRequest || !meetingsDialog.open) return;
    meetingsTeams.hidden = false;
    if (teams.length === 0) {
      meetingsStatus.textContent = '소속 팀이 없습니다. 팀을 만들거나 초대 코드로 참여해 주세요.';
      return;
    }
    teamSelect.replaceChildren(...teams.map((team) => new Option(team.name, team.id)));
    teamField.hidden = false;
    await loadMeetings();
  } catch (error) {
    if (request === meetingRequest && meetingsDialog.open) showMeetingsError(error);
  }
});
