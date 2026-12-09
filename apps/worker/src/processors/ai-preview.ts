/**
 * `ai.preview`: the Global AI Behavior test tool (platform admins).
 *
 * Safe mode: it reads only the platform's behaviour (no business data), runs
 * the same reply pipeline as a WhatsApp reply on a built-in sample business
 * (see @helixa/ai/preview) and returns the decision to the waiting admin.
 * It writes nothing: no message, no order, no conversation, no usage record,
 * and it never enqueues a send.
 */
import { previewReply, type PreviewResult } from "@helixa/ai/preview";
import type { JobMap } from "@helixa/jobs";
import { readBehavior } from "../behavior";
import type { Deps } from "../deps";
import type { AiDeps } from "./ai-reply";

export async function aiPreview(
  deps: Deps,
  ai: AiDeps,
  job: JobMap["ai.preview"],
): Promise<PreviewResult> {
  // Always the latest saved version (a preview right after a save must show it).
  const behavior = await readBehavior(deps.sql);
  const result = await previewReply({
    chat: ai.chat,
    behavior,
    message: job.message,
    scenario: job.scenario,
  });
  // Who ran it and what was decided; never the message text.
  deps.log.info(
    {
      userId: job.userId,
      version: behavior.version,
      scenario: job.scenario,
      decision: result.decision,
      model_called: result.modelCalled,
    },
    "ai behavior preview",
  );
  return result;
}
