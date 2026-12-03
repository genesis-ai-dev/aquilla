// Serialize login-method changes with email changes on the stable account ID.
// The mutation runs in a NEW statement after acquiring the row lock, so it sees
// links committed by a concurrent transaction before we acquired that lock.
export async function accountMutation<T>(db: AquillaDb, userId: number, work: (tx: AquillaDb) => Promise<T>): Promise<T> {
  if (!db.transaction) throw new Error("Account changes require transactions")
  return db.transaction(async tx => {
    await tx.prepare("SELECT id FROM users WHERE id=? FOR UPDATE").bind(userId).first()
    return work(tx)
  })
}

/**
 * Drop agent access a person approved but the agent has not collected yet: an
 * approved device grant (/agent-connect) and an issued MCP authorization code
 * (/oauth/token). Every change that revokes the account's API credentials
 * calls this in the same transaction, because either one would otherwise mint
 * a fresh, non-expiring credential AFTER the revocation: someone holding a
 * stolen session approves their own device code, the owner resets the
 * password, and the agent redeems the grant a minute later. Password reset and
 * email change do the same inside their own statements.
 */
export async function dropUnredeemedAgentGrants(tx: AquillaDb, userId: number): Promise<void> {
  await tx.prepare("DELETE FROM agent_authorizations WHERE status='approved' AND user_id=?").bind(String(userId)).run()
  await tx.prepare("DELETE FROM mcp_oauth_codes WHERE status='issued' AND user_id=?").bind(String(userId)).run()
}
