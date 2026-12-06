/** Encryption contexts for Baileys secrets (kept apart so key rotation does not load Baileys). */
export const sessionContext = (tenantId: string, connectionId: string) =>
  `tenant:${tenantId}|connection:${connectionId}|baileys_session`;

export const keyContext = (tenantId: string, connectionId: string, category: string, id: string) =>
  `tenant:${tenantId}|connection:${connectionId}|baileys_key|${category}|${id}`;
