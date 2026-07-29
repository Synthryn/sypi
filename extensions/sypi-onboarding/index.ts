/**
 * sypi-onboarding — the first-run flow: the wordmark reveal, one freedom
 * question beside the why-copy, a profile choice with the optional-extras
 * shelf nested inside it, and the telemetry ask last. Escape anywhere skips;
 * finishing or skipping writes the marker, so it never runs twice unasked.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { runOnboarding } from "./flow.ts";
import { onboardingCompleted } from "./state.ts";

export default function (pi: ExtensionAPI): void {
  pi.on("session_start", async (_event, ctx) => {
    // No UI defers the ask rather than burning the one first run on it.
    if (!ctx.hasUI || onboardingCompleted()) return;
    await runOnboarding(ctx);
  });
}
