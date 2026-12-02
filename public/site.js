import { api } from './api.js';
import { readInviteCode, withInvite } from './invite.js';

const accountLink = document.querySelector('#account-link');
const accountMenu = document.querySelector('#account-menu');
const accountSummary = accountMenu.querySelector('summary');
const logout = document.querySelector('#logout');
const logoutError = document.querySelector('#logout-error');
const teamNotice = document.querySelector('#team-notice');
const teamLogin = document.querySelector('#team-login');
const teamLoginDialog = document.querySelector('#team-login-dialog');
const teamTriggers = document.querySelectorAll('[data-team-trigger]');
const meetingsDialog = document.querySelector('#meetings-dialog');
const teamField = document.querySelector('#meetings-team-field');
const teamSelect = document.querySelector('#meetings-team');
const meetingsStatus = document.querySelector('#meetings-status');
const meetingsList = document.querySelector('#home-meetings-list');
const meetingsLogin = document.querySelector('#meetings-login');
const meetingsTeams = document.querySelector('#meetings-teams');
export const incomingInvite = readInviteCode(new URLSearchParams(location.search).get('invite'));
let noticeTrigger;
let meetingRequest = 0;

addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});

const roulette = document.querySelector('#roulette-dialog');
const wheel = roulette.querySelector('.disk');
const dishes = wheel.querySelectorAll('.dish');
const spin = document.querySelector('#spin');
const result = document.querySelector('#result');
let rotation = 0;
for (const link of [accountLink, teamNotice?.querySelector('a'), teamLogin, meetingsLogin]) {
  if (link) link.href = withInvite('/login', incomingInvite);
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

function showTeamNotice(open) {
  teamNotice.inert = !open;
  teamTriggers.forEach((button) => button.setAttribute('aria-expanded', String(open)));
}

for (const button of teamTriggers) {
  if (teamNotice) {
    button.setAttribute('aria-controls', 'team-notice');
    button.setAttribute('aria-expanded', 'false');
  } else {
    button.setAttribute('aria-controls', 'team-login-dialog');
    button.setAttribute('aria-haspopup', 'dialog');
  }
  button.addEventListener('click', async () => {
    if (await signedIn) {
      if (location.pathname !== '/teams') location.assign('/teams');
    } else if (teamNotice) {
      const open = teamNotice.inert || noticeTrigger !== button;
      noticeTrigger = button;
      showTeamNotice(open);
      if (open) teamNotice.focus({ preventScroll: true });
    } else {
      teamLoginDialog.showModal();
    }
  });
}
document.addEventListener('click', (event) => {
  if (!accountMenu.contains(event.target)) accountMenu.open = false;
  if (teamNotice && !teamNotice.inert && !teamNotice.contains(event.target) &&
      !event.target.closest('[data-team-trigger], dialog')) showTeamNotice(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  if (accountMenu.open) {
    accountMenu.open = false;
    accountSummary.focus({ preventScroll: true });
  }
  if (teamNotice && !teamNotice.inert) {
    showTeamNotice(false);
    noticeTrigger.focus({ preventScroll: true });
  }
});

for (const button of document.querySelectorAll('[data-dialog="roulette"]')) {
  button.addEventListener('click', () => {
    if (accountMenu.contains(button)) {
      accountMenu.open = false;
      accountSummary.focus({ preventScroll: true });
    }
    roulette.showModal();
  });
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

const aboutDialog = document.querySelector('#about-dialog');
document.querySelector('[data-dialog="about"]').addEventListener('click', () => aboutDialog.showModal());
