/**
 * jardopi-drift — drift nudges: ask-vs-assume classifier + detour counter.
 *
 * Two hook-only mechanisms encoding the ask-never-assume rule without becoming a
 * token-burning nag: a gated, blocking cheapQuery classifier (opt-in, off by
 * default) and a zero-LLM detour counter (on by default). Both are rate-limited
 * and night-suppressed; the classifier additionally requires an interactive UI
 * (an overnight/subagent run has no one to answer). Every knob is profile-tunable
 * via the `drift` key, read defensively.
 *
 * L1: imports only jardopi-core. L2: registers no model-facing tool. L3: no state
 * outside the process (the counter + rate limiter are in-memory, per session).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type AskClassifier, candidateOp, defaultClassifier } from "./classify.ts";
import { type DriftConfig, readDriftConfig } from "./config.ts";
import { classifyTool, DetourCounter, detourNudge } from "./detour.ts";
import { isNight, RateLimiter } from "./nag.ts";

interface ToolEvent {
  toolName: string;
  input: Record<string, unknown>;
  content?: unknown;
  isError?: boolean;
}

/** Literal `type` so the patch is assignable to Pi's `(TextContent | ImageContent)[]`. */
type ResultBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

interface DriftCtx {
  cwd: string;
  hasUI: boolean;
  sessionManager?: { getEntries?: () => unknown[] };
}

/** Injection seams so the extension is driven deterministically in tests. */
export interface DriftDeps {
  readConfig?: (cwd: string) => DriftConfig;
  classify?: AskClassifier;
  now?: () => number;
  recentContext?: (ctx: DriftCtx) => string;
}

const CONTEXT_CAP = 1_500;

/** Defensive — an unrecognized entry shape yields "" rather than throwing. */
export function recentContext(ctx: DriftCtx): string {
  let entries: unknown[];
  try {
    entries = ctx.sessionManager?.getEntries?.() ?? [];
  } catch {
    return "";
  }
  const texts: string[] = [];
  for (const entry of entries) {
    const text = messageText(entry);
    if (text !== undefined) texts.push(text);
  }
  const joined = texts.slice(-4).join("\n").trim();
  return joined.length > CONTEXT_CAP ? joined.slice(joined.length - CONTEXT_CAP) : joined;
}

function messageText(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const record = entry as Record<string, unknown>;
  const message = (record["message"] ?? record["data"] ?? record) as Record<string, unknown>;
  const role = message["role"];
  if (role !== "user" && role !== "assistant") return undefined;
  const content = message["content"];
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    if (
      typeof item === "object" &&
      item !== null &&
      (item as { type?: unknown }).type === "text" &&
      typeof (item as { text?: unknown }).text === "string"
    ) {
      parts.push((item as { text: string }).text);
    }
  }
  const text = parts.join("\n").trim();
  return text === "" ? undefined : text;
}

export function registerDrift(pi: ExtensionAPI, deps: DriftDeps = {}): void {
  const readConfig = deps.readConfig ?? readDriftConfig;
  const now = deps.now ?? ((): number => Date.now());
  const getContext = deps.recentContext ?? recentContext;
  const counter = new DetourCounter();

  // Rate limiter is (re)built lazily so a live config change to rateLimitMs takes
  // effect. The classifier and detour nudge use distinct keys, so their windows
  // are independent within the one limiter.
  let limiterWindow = readConfig("").rateLimitMs;
  let limiter = new RateLimiter(limiterWindow);
  const limiterFor = (windowMs: number): RateLimiter => {
    if (windowMs !== limiterWindow) {
      limiter = new RateLimiter(windowMs);
      limiterWindow = windowMs;
    }
    return limiter;
  };

  // --- tool_call: ask-vs-assume classifier (opt-in, gated, blocking) ---------
  pi.on("tool_call", async (event, ctx) => {
    const typed = event as unknown as ToolEvent;
    const driftCtx = ctx as unknown as DriftCtx;
    const config = readConfig(driftCtx.cwd);

    // Anti-nag gates, cheapest-first — all deterministic, BEFORE any spawn.
    if (!config.classifier) return undefined; // opt-in: off by default
    if (!driftCtx.hasUI) return undefined; // headless: no one to answer a question
    if (isNight(new Date(now()), config.night)) return undefined;
    const candidate = candidateOp(typed.toolName, typed.input ?? {});
    if (candidate === undefined) return undefined;
    // Consume the rate-limit slot on the RUN (not just the block), so a "no
    // question needed" verdict still bounds the next spawn to one per window.
    if (!limiterFor(config.rateLimitMs).allow("classifier", now())) return undefined;

    const classify = deps.classify ?? defaultClassifier(config.classifierTimeoutMs);
    const decision = await classify(getContext(driftCtx), candidate);
    // Fail-open: no auth / spawn fail / timeout / off-schema / "no question" all
    // let the op proceed — a background gate must never block real work on itself.
    if (decision === undefined || !decision.needQuestion) return undefined;
    const question = decision.question.trim();
    if (question === "") return undefined;

    return {
      block: true,
      reason:
        `ask-before-assume: before \`${candidate.label}\`, clarify with the user first — ` +
        `${question} Ask this (do not guess); proceed only once you have the answer, ` +
        "or are certain the assumption is safe.",
    };
  });

  // --- tool_result: detour counter (deterministic, zero-LLM, appended nudge) --
  pi.on("tool_result", async (event, ctx) => {
    const typed = event as unknown as ToolEvent;
    const driftCtx = ctx as unknown as DriftCtx;
    const config = readConfig(driftCtx.cwd);
    if (!config.detour) return undefined;

    const input = typed.input ?? {};
    // A FAILED edit changed nothing — do not let it reset the detour count.
    if (classifyTool(typed.toolName, input) === "reset" && typed.isError === true) {
      return undefined;
    }
    const effect = counter.record(typed.toolName, input);
    if (effect !== "increment") {
      // Real progress (an applied edit) clears the drift signal AND forgets the
      // detour rate-limit key, so a genuinely-new detour later can nudge again.
      if (effect === "reset") limiterFor(config.rateLimitMs).reset("detour");
      return undefined;
    }

    if (!counter.crossed(config.detourThreshold)) return undefined;
    if (isNight(new Date(now()), config.night)) return undefined;
    if (!limiterFor(config.rateLimitMs).allow("detour", now())) return undefined;

    const blocks: ResultBlock[] = Array.isArray(typed.content)
      ? (typed.content as ResultBlock[])
      : [];
    const nudge: ResultBlock = { type: "text", text: detourNudge(counter.value) };
    return { content: [...blocks, nudge] };
  });
}

export default function (pi: ExtensionAPI): void {
  registerDrift(pi);
}
