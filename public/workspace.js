const view = document.querySelector('#view');
const pageError = document.querySelector('#page-error');
const dateFormat = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul',
});

addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});

async function api(path, data) {
  const options = data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  };
  const response = await fetch(`/api${path}`, options);
  if (response.status === 204) return;
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.message);
    error.code = body.code;
    throw error;
  }
  return body;
}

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

function renderAuth(mode) {
  showView(mode);
  bindForm(view.querySelector('form'), async (data) => {
    await api(`/auth/${mode}`, data);
    location.assign('/teams');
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
    document.querySelector('#copy-invite').addEventListener('click', async () => {
      const status = document.querySelector('#copy-status');
      try {
        await navigator.clipboard.writeText(team.inviteCode);
        status.textContent = '초대 코드를 복사했습니다.';
      } catch {
        status.textContent = '화면에서 초대 코드를 선택해 복사해 주세요.';
      }
    });
    document.querySelector('#create-meeting-section').hidden = false;
    bindForm(document.querySelector('#create-meeting'), async (data) => {
      const { meeting } = await api(`${teamPath}/meetings`, data);
      location.assign(`${teamPath}/meetings/${meeting.id}`);
    });
  }
}

async function renderMeeting(teamId, meetingId) {
  const { meeting } = await api(`/teams/${teamId}/meetings/${meetingId}`);
  showView('meeting');
  document.querySelector('#team-link').href = `/teams/${meeting.teamId}`;
  document.querySelector('#meeting-title').textContent = meeting.title;
  const createdAt = document.querySelector('#created-at');
  createdAt.dateTime = meeting.createdAt;
  createdAt.textContent = dateFormat.format(new Date(meeting.createdAt));
  document.querySelector('#meeting-description').hidden = !meeting.description;
  document.querySelector('#description').textContent = meeting.description;
}

async function init() {
  const [, section, teamId, , meetingId] = location.pathname.split('/');
  const page = section.toLowerCase();
  if (page === 'login' || page === 'register') {
    renderAuth(page);
    return;
  }

  const { user } = await api('/me');
  document.querySelector('#display-name').textContent = user.displayName;
  document.querySelector('#user-nav').hidden = false;
  const logout = document.querySelector('#logout');
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    try {
      await api('/auth/logout', {});
      location.assign('/');
    } catch (error) {
      showError(pageError, error);
      logout.disabled = false;
    }
  });

  if (meetingId) await renderMeeting(teamId, meetingId);
  else if (teamId) await renderTeam(teamId);
  else await renderTeams();
}

try {
  await init();
  const heading = view.querySelector('h1');
  if (heading) document.title = `${heading.textContent} | 오늘뭐먹지?`;
} catch (error) {
  showError(pageError, error);
} finally {
  view.setAttribute('aria-busy', 'false');
}
