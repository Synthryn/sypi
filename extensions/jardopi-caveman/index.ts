/**
 * jardopi-caveman — caveman-compress the model's own prose output.
 *
 * On `message_end`, when the active profile sets `caveman.output: true`, the
 * finalized assistant message's text parts are rewritten in terse caveman
 * (articles + hedge fillers dropped, whitespace tidied). Because message_end
 * fires before persistence, the compressed message is what gets stored and
 * re-sent on every following turn — so the saving compounds across the session.
 *
 * Safety (the LLMLingua lesson): the transform is REMOVAL-ONLY and deterministic
 * — no word is abbreviated or rewritten, code spans are masked, and only
 * `type:"text"` parts are touched. toolCall arguments, thinking blocks, signed
 * text, identifiers, line-numbers, paths, and error strings all pass through
 * byte for byte. Off by default; there is no command — it is a profile setting,
 * toggled where every other tunable lives.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, readProfile } from "../../core/index.ts";
import { cavemanOutputEnabled, compressAssistantContent } from "./compress.ts";

/** The content array of an assistant message, else undefined for any other message. */
function assistantContent(message: unknown): unknown[] | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  if ((message as { role?: unknown }).role !== "assistant") return undefined;
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) ? content : undefined;
}

export default function (pi: ExtensionAPI): void {
  pi.on("message_end", (event, ctx) => {
    const message = event.message;
    const content = assistantContent(message);
    if (content === undefined) return undefined; // only the model's own messages
    if (!cavemanOutputEnabled(readProfile(activeProfile(ctx.cwd)))) return undefined;
    const compressed = compressAssistantContent(content);
    if (compressed === undefined) return undefined; // nothing droppable — leave as-is
    // Replace only the content array; role, usage, model, stopReason, … are kept.
    // The cast re-attaches the message's static type after the structural edit —
    // the shape is unchanged (still text/toolCall/thinking parts).
    return { message: { ...message, content: compressed } as typeof message };
  });
}
