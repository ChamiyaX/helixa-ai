/**
 * Whether an AI reply must be dropped instead of sent (both providers).
 *
 * A normal AI reply goes out only while the conversation is still with the AI at
 * the version it was generated for. An assist reply (made while the conversation
 * is with the team) goes out only if the version is unchanged and no person
 * replied or took over after it was made.
 */
export function aiReplySuperseded(r: {
  ai_assist: boolean;
  agent_after: boolean | null;
  control_mode: string;
  current_version: number;
  conversation_version: number | null;
}): boolean {
  if (r.current_version !== r.conversation_version) return true;
  if (r.ai_assist) return r.control_mode !== "human" || r.agent_after === true;
  return r.control_mode !== "ai";
}
