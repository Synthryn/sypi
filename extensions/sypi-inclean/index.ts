/**
 * jardopi-inclean — cleans the user's input on the `input` event (ANSI-strip
 * always, filler-compress unless the profile disables it). Only rewrites the
 * newest `source:"interactive"` message, so prompt caching stays intact.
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
