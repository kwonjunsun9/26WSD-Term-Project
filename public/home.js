import { api } from './api.js';
import { capitalizeInvite, readInviteCode, withInvite } from './invite.js';

import { incomingInvite } from './site.js';

const inviteForm = document.querySelector('#invite-form');
const invite = inviteForm.elements.invite;
const joinButton = inviteForm.querySelector('[type="submit"]');
const clearInvite = document.querySelector('#clear-invite');
const joinStatus = document.querySelector('#join-status');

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
  joinStatus.textContent = '초대 코드가 입력되었습니다. 참여하기를 눌러 주세요.';
}
invite.addEventListener('input', updateInviteInput);
capitalizeInvite(invite);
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
    showInviteError('초대 코드 6자리 또는 공유받은 링크를 입력해 주세요.');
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
