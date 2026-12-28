/**
 * The public handle for a pending invite.
 *
 * The org access read (services/org-access-places.ts) names a pending invite
 * by this ref, never by its token: the token is the credential that redeems
 * the invite, and the access tree is read by people who must not be able to
 * redeem it. The ref is all the People list has, so it is also what "Cancel
 * invitation" sends back. The revoke routes therefore take either the token
 * (the platform admin screen, which lists tokens) or the ref.
 *
 * A token is 32 hex characters and a ref is 24, so one can never be read as
 * the other.
 */
export async function inviteRef(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))
  return [...new Uint8Array(digest).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

/** The pending token that `tokenOrRef` names, or null when it names none of them. */
export async function resolveInviteToken(
  pendingTokens: readonly string[],
  tokenOrRef: string,
): Promise<string | null> {
  for (const token of pendingTokens) {
    if (token === tokenOrRef || (await inviteRef(token)) === tokenOrRef) return token
  }
  return null
}
