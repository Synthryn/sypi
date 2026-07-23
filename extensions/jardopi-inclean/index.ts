/**
 * jardopi-inclean — clean the user's input before it reaches the model on the
 * `input` event (ANSI-strip always, filler-compress unless the profile disables
 * it). Cache-safety: rewriting only the newest user message — which sits *after*
 * the cached system-prompt + history prefix — never invalidates prompt caching.
 * Only `source:"interactive"` input is touched; programmatic injects pass through.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, incleanFillerEnabled, readProfile } from "../../core/index.ts";
import { cleanInput } from "./clean.ts";

export default function (pi: ExtensionAPI): void {
  pi.on("input", (event, ctx) => {
    if (event.source !== "interactive") return { action: "continue" as const };
    const filler = incleanFillerEnabled(readProfile(activeProfile(ctx.cwd)));
    const cleaned = cleanInput(event.text, { filler });
    if (cleaned === event.text) return { action: "continue" as const };
    return event.images !== undefined
      ? { action: "transform" as const, text: cleaned, images: event.images }
      : { action: "transform" as const, text: cleaned };
  });
}
