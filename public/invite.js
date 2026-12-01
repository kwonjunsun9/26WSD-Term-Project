const inviteCodePattern = /^[0-9a-f]{24}$/i;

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

export function withInvite(path, inviteCode) {
  return inviteCode ? `${path}?${new URLSearchParams({ invite: inviteCode })}` : path;
}
