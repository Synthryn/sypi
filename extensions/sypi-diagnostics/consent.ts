/**
 * sypi-diagnostics/consent — asked once, ever, and only by us.
 *
 * `askedAt` is written the moment an answer exists, and its presence is the
 * only thing the ask is gated on: not a profile, not a version, not a session.
 * No other setting is read as an answer. A user who answered some other
 * vendor's question about that vendor's analytics has told us nothing, so
 * transmission waits on our own prompt or does not happen.
 */
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import { readDiagnosticsState, updateDiagnosticsState, type Consent } from "./config.ts";

const PROMPT_TITLE = "share diagnostics?";
const PROMPT_SHARE = "yes - help make sypi better";
const PROMPT_DECLINE = "no - send nothing";
const PROMPT_EXPLAINER =
  "never your code, paths, prompts or credentials - we don't care what you're building. " +
  "we count how often each command and tool runs, collect crash reports, and attach a " +
  "random non-identifiable id so one install's reports group together. it helps us fix " +
  "what's actually broken, for you and everyone else; esc declines";

/** Record an answer, whether it is the first one or a later change from the board. */
export function setConsent(consent: Consent, now: number): void {
  updateDiagnosticsState((current) => ({
    ...current,
    consent,
    consentSource: "prompt",
    askedAt: current.askedAt ?? now,
  }));
}

/**
 * The recorded answer, asking for one if none exists yet. Without a UI the ask
 * is deferred rather than assumed: `undefined` sends nothing this session and
 * leaves the one ask still owed.
 */
export async function resolveConsent(
  ctx: Pick<ExtensionContext, "hasUI" | "ui">,
  now: number,
): Promise<Consent | undefined> {
  const state = readDiagnosticsState();
  if (state.askedAt !== undefined) return state.consent ?? "denied";

  if (!ctx.hasUI) return undefined;

  ctx.ui.notify(PROMPT_EXPLAINER, "info");
  const answer = await ctx.ui.select(PROMPT_TITLE, [PROMPT_SHARE, PROMPT_DECLINE]);
  const consent: Consent = answer === PROMPT_SHARE ? "granted" : "denied";
  setConsent(consent, now);
  ctx.ui.notify(
    consent === "granted"
      ? "diagnostics on - errors and command counts only"
      : "diagnostics off - nothing is sent",
    "info",
  );
  return consent;
}
