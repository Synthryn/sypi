/**
 * sypi-prompt — binds the prompt builder to the per-turn hook.
 *
 * before_agent_start: appends the blocks `core/prompt.ts` assembles for the
 * active model and profile. Project rules files are the host's job now; this
 * extension no longer touches the message list.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { composeSystemPrompt, promptSwitchesFor } from "../../core/prompt.ts";
import { dumpPrompt } from "../../core/prompt-dump.ts";
import { resolveProfile } from "../../core/profile.ts";

export default function (pi: ExtensionAPI): void {
  pi.on("before_agent_start", async (event, ctx) => {
    const model = ctx.model;
    const modelId =
      typeof model === "object" && model !== null && "id" in model ? String(model.id) : "";
    const current = typeof event.systemPrompt === "string" ? event.systemPrompt : "";
    // Defensive: profile resolution fails safe to undefined (missing file, bad
    // JSON, schema mismatch) — every block defaults on, off only when set false.
    const composed = composeSystemPrompt(
      current,
      modelId,
      promptSwitchesFor(resolveProfile(ctx.cwd)),
    );
    // Env-gated debug dump of the composed prompt (no-op when unset).
    dumpPrompt(`before_agent_start model=${modelId || "unknown"}`, composed);
    return { systemPrompt: composed };
  });
}
