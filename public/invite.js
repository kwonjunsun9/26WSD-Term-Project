const inviteCodePattern = /^[0-9a-z]{6}$/i;

export function readInviteCode(value) {
  const text = value?.trim() ?? '';
  if (inviteCodePattern.test(text)) return text.toUpperCase();

  try {
    const link = new URL(text);
    const code = link.searchParams.get('invite') ?? '';
    if (['http:', 'https:'].includes(link.protocol) && inviteCodePattern.test(code)) {
      return code.toUpperCase();
    }
  } catch {
    // A value without an invite code can be rejected by the caller.
  }
  return null;
}

// Shows a typed code in capital letters. A link keeps its letters.
export function capitalizeInvite(input) {
  input.addEventListener('input', () => {
    if (!/^[0-9a-z]{1,6}$/i.test(input.value) || input.value === input.value.toUpperCase()) return;
    const { selectionStart, selectionEnd } = input;
    input.value = input.value.toUpperCase();
    input.setSelectionRange(selectionStart, selectionEnd);
  });
}

export function withInvite(path, inviteCode) {
  return inviteCode ? `${path}?${new URLSearchParams({ invite: inviteCode })}` : path;
}
