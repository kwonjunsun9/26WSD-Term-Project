import { api } from './api.js';
import { withInvite } from './invite.js';
import { incomingInvite, session } from './site.js';
import { signupRules } from './signup-rules.js';

const view = document.querySelector('#view');
const pageError = document.querySelector('#page-error');
const dateFormat = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul',
});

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

function listItems(id, items, render) {
  const list = document.querySelector(`#${id}-list`);
  const empty = document.querySelector(`#${id}-empty`);
  empty.hidden = items.length !== 0;
  list.hidden = items.length === 0;
  for (const item of items) {
    const { title, href, detail } = render(item);
    const row = document.createElement('li');
    const link = document.createElement('a');
    const meta = document.createElement('span');
    link.href = href;
    link.textContent = title;
    meta.textContent = detail;
    row.append(link, meta);
    list.append(row);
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
  if (mode === 'register') configureSignup(form);
  if (incomingInvite) {
    const switchAuth = view.querySelector('.auth-switch a');
    switchAuth.href = withInvite(switchAuth.pathname, incomingInvite);
    const hint = document.createElement('p');
    hint.className = 'auth-invite-hint';
    hint.id = 'auth-invite-hint';
    hint.textContent = '계속하면 홈에서 초대받은 팀에 참여할 수 있어요.';
    form.setAttribute('aria-describedby', hint.id);
    form.prepend(hint);
  }
  bindForm(form, async (data) => {
    await api(`/auth/${mode}`, data);
    const destination = mode === 'login' || incomingInvite ? '/' : '/teams';
    location.assign(withInvite(destination, incomingInvite));
  });
}

async function renderTeams() {
  const { teams } = await api('/teams');
  showView('teams');
  listItems('teams', teams, (team) => ({ title: team.name, href: `/teams/${team.id}`, detail: roleName(team.role) }));
  for (const [formId, path] of [['create-team', '/teams'], ['join-team', '/teams/join']]) {
    bindForm(document.getElementById(formId), async (data) => {
      const { team } = await api(path, data);
      location.assign(`/teams/${team.id}`);
    });
  }
}

async function renderTeam(teamId) {
  const { team, meetings } = await api(`/teams/${teamId}`);
  const teamPath = `/teams/${team.id}`;
  showView('team');
  document.querySelector('#team-name').textContent = team.name;
  document.querySelector('#team-role').textContent = roleName(team.role);
  listItems('meetings', meetings, (meeting) => ({
    title: meeting.title,
    href: `${teamPath}/meetings/${meeting.id}`,
    detail: dateFormat.format(new Date(meeting.createdAt)),
  }));

  if (team.role === 'LEADER') {
    document.querySelector('#invite').hidden = false;
    document.querySelector('#invite-code').textContent = team.inviteCode;
    const inviteLink = document.querySelector('#invite-link');
    inviteLink.value = new URL(withInvite('/', team.inviteCode), location.origin).href;
    const status = document.querySelector('#copy-status');
    for (const [buttonId, value, label] of [
      ['copy-invite', team.inviteCode, '초대 코드'],
      ['copy-invite-link', inviteLink.value, '초대 링크'],
    ]) {
      document.getElementById(buttonId).addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(value);
          status.textContent = `${label}를 복사했습니다.`;
        } catch {
          if (buttonId === 'copy-invite-link') {
            inviteLink.focus();
            inviteLink.select();
          }
          status.textContent = `화면에서 ${label}를 선택해 복사해 주세요.`;
        }
      });
    }
    document.querySelector('#create-meeting-section').hidden = false;
    bindForm(document.querySelector('#create-meeting'), async (data) => {
      const { meeting } = await api(`${teamPath}/meetings`, data);
      location.assign(`${teamPath}/meetings/${meeting.id}`);
    });
  }
}

function setupMeal(path, userId, initial) {
  const meal = document.querySelector('#meal');
  const find = (selector) => meal.querySelector(selector);
  const controls = find('#meal-controls');
  const errorMessage = find('#meal-error');
  const newCandidate = find('#new-candidate');
  const candidateList = find('#meal-candidates');
  const candidateTemplate = document.querySelector('#meal-candidate');
  const close = find('#close-meal');
  const openVoting = find('#open-voting');
  const finalizeRandom = find('#finalize-random');
  const finalizeVote = find('#finalize-vote');
  const stateLabels = {
    COLLECTING: '후보 접수 중',
    CLOSED: '후보 접수 마감',
    VOTING: '투표 중',
    FINALIZED: '식사 메뉴 확정',
  };

  async function run(action, { refresh = true } = {}) {
    if (controls.disabled) return;
    controls.disabled = true;
    errorMessage.hidden = true;
    try {
      const result = await action();
      if (refresh) {
        render(await api(path));
        find('#meal-heading').focus();
      }
      return result;
    } catch (error) {
      if (error.status === 409) {
        await api(path).then(render).catch(() => {});
        find('#meal-heading').focus();
      }
      showError(errorMessage, error);
    } finally {
      controls.disabled = false;
    }
  }

  function renderCandidate(candidate, { collecting, voting, showVotes, votedCandidateId, tie, leader, highestCount }) {
    const row = candidateTemplate.content.firstElementChild.cloneNode(true);
    const field = (name) => row.querySelector(`[data-${name}]`);
    field('name').textContent = candidate.name;
    field('proposer').textContent = `제안자 ${candidate.submittedByName}`;
    field('votes').hidden = !showVotes;
    const myVote = candidate.id === votedCandidateId;
    field('votes').textContent = `${candidate.votes}표${myVote ? ' · 내 표' : ''}`;
    const candidatePath = `${path}/candidates/${candidate.id}`;

    if (collecting && candidate.submittedBy === userId) {
      const edit = field('edit');
      const remove = field('delete');
      const form = field('edit-form');
      const input = form.elements.name;
      edit.hidden = false;
      remove.hidden = false;
      edit.setAttribute('aria-label', `${candidate.name} 수정`);
      remove.setAttribute('aria-label', `${candidate.name} 삭제`);
      edit.addEventListener('click', () => {
        input.value = candidate.name;
        form.hidden = false;
        input.focus();
      });
      field('cancel').addEventListener('click', () => {
        form.hidden = true;
        edit.focus();
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        run(() => api(candidatePath, { name: input.value }, 'PATCH'));
      });
      remove.addEventListener('click', () => run(() => api(candidatePath, undefined, 'DELETE')));
    }

    if (voting && votedCandidateId === null) {
      const vote = field('vote');
      vote.hidden = false;
      vote.setAttribute('aria-label', `${candidate.name}에 투표`);
      vote.addEventListener('click', () => run(() => api(`${path}/votes`, { candidateId: candidate.id })));
    }
    if (leader && tie && candidate.votes === highestCount) {
      const pick = field('pick');
      pick.hidden = false;
      pick.setAttribute('aria-label', `${candidate.name}으로 확정`);
      pick.addEventListener('click', () => run(() => api(`${path}/finalize-vote`, { candidateId: candidate.id })));
    }
    return row;
  }

  function render({ role, meal: { state, candidates, votedCandidateId, result } }) {
    const leader = role === 'LEADER';
    const collecting = state === 'COLLECTING';
    const voting = state === 'VOTING';
    const highestCount = candidates[0]?.votes ?? 0;
    const tie = voting && highestCount > 0 && candidates[1]?.votes === highestCount;
    find('#meal-status').textContent = stateLabels[state];
    newCandidate.hidden = !collecting;
    find('#meal-candidates-empty').hidden = candidates.length > 0;
    candidateList.replaceChildren();
    for (const candidate of candidates) {
      candidateList.append(renderCandidate(candidate, {
        collecting, voting, showVotes: voting || result?.method === 'VOTE',
        votedCandidateId, tie, leader, highestCount,
      }));
    }

    find('#meal-result').hidden = !result;
    if (result) {
      find('#meal-result-name').textContent = result.name;
      find('#meal-result-method').textContent = result.method === 'VOTE' ? '팀원 투표로 확정' : '제출된 후보에서 랜덤 확정';
    }

    close.hidden = !leader || !collecting || candidates.length === 0;
    openVoting.hidden = finalizeRandom.hidden = !leader || state !== 'CLOSED';
    finalizeVote.hidden = !leader || !voting || highestCount === 0 || tie;
    let message = '';
    if (state === 'CLOSED' && !leader) message = '팀장이 결정 방식을 선택하면 진행됩니다.';
    if (voting && votedCandidateId === null) message = '후보 하나에 한 표를 행사할 수 있습니다.';
    if (voting && leader && highestCount === 0) message = '한 표 이상 들어오면 결과를 확정할 수 있습니다.';
    if (leader && tie) message = '공동 1위 메뉴 중 하나를 선택해 확정하세요.';
    const instruction = find('#meal-instruction');
    instruction.textContent = message;
    instruction.hidden = !message;
  }

  find('#recommend-meal').addEventListener('click', async () => {
    const recommendation = await run(() => api(`${path}/recommendation`, {}), { refresh: false });
    if (recommendation) {
      newCandidate.elements.name.value = recommendation.name;
      newCandidate.elements.name.focus();
    }
  });
  newCandidate.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      await api(`${path}/candidates`, { name: newCandidate.elements.name.value });
      newCandidate.reset();
    });
  });
  for (const [button, action] of [[close, 'close'], [openVoting, 'open-voting'],
    [finalizeRandom, 'finalize-random'], [finalizeVote, 'finalize-vote']]) {
    button.addEventListener('click', () => run(() => api(`${path}/${action}`, {})));
  }
  find('#refresh-meal').addEventListener('click', () => run(() => {}));
  render(initial);
}

async function renderMeeting(teamId, meetingId, userId) {
  const path = `/teams/${teamId}/meetings/${meetingId}`;
  const [{ meeting }, meal] = await Promise.all([api(path), api(`${path}/meal`)]);
  showView('meeting');
  document.querySelector('#team-link').href = `/teams/${meeting.teamId}`;
  document.querySelector('#meeting-title').textContent = meeting.title;
  const createdAt = document.querySelector('#created-at');
  createdAt.dateTime = meeting.createdAt;
  createdAt.textContent = dateFormat.format(new Date(meeting.createdAt));
  document.querySelector('#meeting-description').hidden = !meeting.description;
  document.querySelector('#description').textContent = meeting.description;
  setupMeal(`${path}/meal`, userId, meal);
}

async function init() {
  const [, section, teamId, , meetingId] = location.pathname.split('/');
  const page = section.toLowerCase();
  if (page === 'login' || page === 'register') {
    renderAuth(page);
    return;
  }

  const { user } = await session;

  if (meetingId) await renderMeeting(teamId, meetingId, user.id);
  else if (teamId) await renderTeam(teamId);
  else await renderTeams();
}

try {
  await init();
  const heading = view.querySelector('h1');
  if (heading) document.title = `${heading.dataset.pageTitle ?? heading.textContent} | DO Eat`;
} catch (error) {
  showError(pageError, error);
} finally {
  view.setAttribute('aria-busy', 'false');
}
