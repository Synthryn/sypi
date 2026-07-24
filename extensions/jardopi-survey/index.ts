/**
 * jardopi-survey — the session-start repo map. Domain: survey.
 *
 * The agent opens a session blind and burns dozens of serial recon calls (`ls`,
 * `cat package.json`, `.git` probes) rebuilding facts code can compute for
 * free. This extension computes them once — git roots (including a
 * parent-of-repos layout), each repo's name@version, its formatter/lint/test
 * commands, and a shallow dir skeleton — and injects them as one compact block
 * on the first context event of the session.
 *
 * L1 — imports only `../../core/index.ts`, node builtins, typebox, and the Pi
 * host. L2 — zero tools registered; nothing is added to the model surface.
 * L3 — the artifact lives under `~/.pi/agent/jardopi/survey/<slug>/`, never the
 * user's repo. The injection is hard-capped by `survey.tokenCap` (default 600)
 * and the whole extension is a no-op when `survey.enabled` is false. Every
 * failure is non-fatal: a broken survey degrades to no injection, never a
 * startup error.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, readProfile } from "../../core/index.ts";
import { renderSurvey, SURVEY_MARKER } from "./render.ts";
import { readSurvey, writeSurvey } from "./store.ts";
import { computeSurvey, stampRepos, SURVEY_VERSION, type SurveyData, surveyKey } from "./survey.ts";

export interface SurveyConfig {
  /** Inject the survey at all. */
  enabled: boolean;
  /** Hard ceiling on the injected block, in chars/4 tokens. */
  tokenCap: number;
}

export const DEFAULT_CONFIG: SurveyConfig = { enabled: true, tokenCap: 600 };

const CONFIG_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  tokenCap: Type.Optional(Type.Number()),
});

/**
 * The active profile's `survey` knobs. Read defensively — a missing, malformed,
 * or nonsense value falls back to the defaults, so a hand-edited profile can
 * never make session start throw.
 */
export function readSurveyConfig(cwd: string): SurveyConfig {
  const raw = (readProfile(activeProfile(cwd)) as { survey?: unknown } | undefined)?.survey;
  if (!Check(CONFIG_SCHEMA, raw)) return DEFAULT_CONFIG;
  const cap = raw.tokenCap;
  return {
    enabled: raw.enabled ?? DEFAULT_CONFIG.enabled,
    tokenCap:
      typeof cap === "number" && Number.isFinite(cap) && cap > 0
        ? Math.floor(cap)
        : DEFAULT_CONFIG.tokenCap,
  };
}

/**
 * The survey for `cwd`, recomputed only when the cache key (git HEADs +
 * manifest mtimes) moved. Undefined when the directory holds neither a git
 * root nor a manifest — there is nothing to survey, so nothing is injected.
 */
export function ensureSurvey(cwd: string): SurveyData | undefined {
  const stamps = stampRepos(cwd);
  if (stamps.length === 0) return undefined;
  const key = surveyKey(stamps);
  const cached = readSurvey(cwd);
  if (cached !== undefined && cached.key === key && cached.version === SURVEY_VERSION) {
    return cached; // cache hit — no walk, no write
  }
  const data = computeSurvey(cwd, stamps, key);
  writeSurvey(cwd, data);
  return data;
}

/** Does a message already carry the injected survey? Content is string | parts. */
function containsMarker(content: unknown): boolean {
  if (typeof content === "string") return content.includes(SURVEY_MARKER);
  if (Array.isArray(content)) {
    return content.some(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof (part as { text: unknown }).text === "string" &&
        (part as { text: string }).text.includes(SURVEY_MARKER),
    );
  }
  return false;
}

/** The injected block for `cwd`, or undefined when there is nothing to say. */
export function surveyBlock(cwd: string): string | undefined {
  const config = readSurveyConfig(cwd);
  if (!config.enabled) return undefined;
  const data = ensureSurvey(cwd);
  if (data === undefined) return undefined;
  const text = renderSurvey(data, config.tokenCap);
  return text === "" ? undefined : text;
}

export default function (pi: ExtensionAPI): void {
  let injected = false;

  // Warm the cache while the model is still starting up, so the first context
  // event pays a cache hit rather than the walk. Purely an optimisation — the
  // context hook computes on its own if this never ran.
  pi.on("session_start", (_event, ctx): void => {
    try {
      ensureSurvey(ctx.cwd);
    } catch {
      // best-effort warm-up: a survey failure never interrupts session start
    }
  });

  pi.on("context", (event, ctx) => {
    if (injected) return undefined;
    try {
      const text = surveyBlock(ctx.cwd);
      if (text === undefined) return undefined;
      // Host versions drift; treat a shape we don't recognise as "no messages"
      // rather than throwing out of a startup hook.
      const messages = Array.isArray(event.messages) ? event.messages : [];
      injected = true;
      // A resumed/forked session already carries the block — leave it alone.
      if (messages.some((message) => "content" in message && containsMarker(message.content))) {
        return undefined;
      }
      return {
        messages: [{ role: "user" as const, content: text, timestamp: Date.now() }, ...messages],
      };
    } catch {
      return undefined; // degrade to no injection, never a startup error
    }
  });
}
