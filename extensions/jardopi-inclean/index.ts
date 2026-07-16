/**
 * jardopi-inclean — clean the user's input before it reaches the model.
 *
 * On the `input` event it strips ANSI/VT escape sequences from the outgoing
 * user message (always on — terminal pastes carry them) and, unless the active
 * profile sets `inclean.filler: false`, drops filler words from prose while
 * leaving code spans verbatim. There is no command: filler-compress is a
 * profile setting (on by default), toggled where every other tunable lives.
 *
 * Cache-safety: the transform is DETERMINISTIC (pure string rules in
 * `clean.ts`, no clock/random/model), so the same input always yields the same
 * output. It rewrites only the newest user message — which sits *after* the
 * cached system-prompt + history prefix — so it never invalidates prompt
 * caching. Only `source:"interactive"` input is touched; programmatic injects
 * (e.g. another extension's `sendUserMessage`) pass through untouched.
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
