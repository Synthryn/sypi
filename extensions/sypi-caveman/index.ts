/**
 * jardopi-caveman: caveman-compress the model's own prose output.
 *
 * On `message_end`, when `caveman.output: true` in the profile, the finalized
 * assistant message's text parts are rewritten in terse caveman before
 * persistence, so the saving compounds every following turn. Removal-only and
 * deterministic: only `type:"text"` parts are touched — code spans, toolCall
 * arguments, and thinking blocks pass through byte for byte. Off by default.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, readProfile } from "../../core/index.ts";
import { cavemanOutputEnabled, compressAssistantContent } from "./compress.ts";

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
    if (compressed === undefined) return undefined; // nothing droppable, leave as-is
    // Replace only the content array; the cast re-attaches the static type.
    return { message: { ...message, content: compressed } as typeof message };
  });
}
