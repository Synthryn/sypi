/**
 * sypi-loopguard — catch runaway repetition before it burns the budget.
 * Two deterministic, in-memory guards on `tool_call`: a loop detector
 * (canonicalize + hash each call, block once a hash repeats too often) and
 * a budget circuit-breaker (hard stop once session spend hits a profile cap).
 */
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { activeProfile, readProfile, type Profile } from "../../core/profile.ts";
import { sessionCost } from "@synthryn/sypi-coding-agent";
import { DEFAULT_LOOPGUARD_CONFIG, readLoopguardConfig } from "./config.ts";

/** FNV-1a 32-bit hash → 8-char hex. Deterministic, dependency-free. */
export function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Collapse insignificant string variation so near-identical retries match. */
function normalizeString(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Stable, order-independent string form of a tool input (keys sorted). */
function canonicalize(value: unknown): string {
  if (typeof value === "string") return normalizeString(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .toSorted()
      .map((key) => `${key}:${canonicalize(record[key])}`)
      .join(",")}}`;
  }
  return "";
}

/** Hash a tool call to a signature that collapses trivially-reformatted retries. */
export function toolCallSignature(toolName: string, input: unknown): string {
  return hashString(`${toolName}\u0000${canonicalize(input)}`);
}

export interface LoopDetector {
  /** Record a signature; true when it now constitutes a repeat cycle to block. */
  check(signature: string): boolean;
}

/** A sliding-window repeat detector over tool-call signatures. */
export function createLoopDetector(window: number, repeatLimit: number): LoopDetector {
  const recent: string[] = [];
  return {
    check(signature: string): boolean {
      let prior = 0;
      for (const seen of recent) if (seen === signature) prior += 1;
      recent.push(signature);
      if (recent.length > window) recent.shift();
      return prior + 1 >= repeatLimit;
    },
  };
}

/**
 * Session API spend cap from the active profile's `loopguard.budgetUsd`, or
 * undefined (breaker off). The block is declared in the profile registry but
 * not strictly validated at load, so the value is validated here at the read.
 */
export function readBudgetCap(profile: Profile | undefined): number | undefined {
  if (profile === undefined) return undefined;
  const raw = (profile as unknown as { loopguard?: unknown }).loopguard;
  if (typeof raw !== "object" || raw === null) return undefined;
  const cap = (raw as Record<string, unknown>)["budgetUsd"];
  return typeof cap === "number" && Number.isFinite(cap) && cap > 0 ? cap : undefined;
}

/** Model-facing reason for a blocked repeat cycle (rides the prior-output hint). */
export function loopBlockReason(
  toolName: string,
  repeatLimit: number = DEFAULT_LOOPGUARD_CONFIG.repeatLimit,
): string {
  return (
    `Loop guard: this \`${toolName}\` call repeats one you already made ` +
    `${repeatLimit - 1}+ times this session — its result is already in your transcript, so ` +
    `running it again yields nothing new. Do NOT retry the same call: reuse the earlier result, or ` +
    `change approach (different arguments, a different tool, or ask the user).`
  );
}

/** Model-facing reason for a tripped budget breaker. */
export function budgetBlockReason(spentUsd: number, capUsd: number): string {
  return (
    `Budget guard: this session has spent about $${spentUsd.toFixed(2)}, at or over the ` +
    `$${capUsd.toFixed(2)} cap in your profile (loopguard.budgetUsd). Tool calls are paused to stop ` +
    `runaway spend. Tell the user the cap was reached — they can raise or clear it in the profile.`
  );
}

/**
 * OAuth predicate for `sessionCost` (subscription turns are $0). Derived from
 * `ctx.modelRegistry` when present; degrades to "nothing is OAuth" (all cost
 * counted) when the host does not expose it — the safe side for a spend cap.
 */
function makeIsOAuth(ctx: ExtensionContext): (provider: string, modelId: string) => boolean {
  const registry = (ctx as unknown as { modelRegistry?: unknown }).modelRegistry;
  if (
    typeof registry !== "object" ||
    registry === null ||
    typeof (registry as { find?: unknown }).find !== "function" ||
    typeof (registry as { isUsingOAuth?: unknown }).isUsingOAuth !== "function"
  ) {
    return () => false;
  }
  const find = (registry as { find: (provider: string, modelId: string) => unknown }).find.bind(
    registry,
  );
  const isUsingOAuth = (
    registry as { isUsingOAuth: (model: unknown) => boolean }
  ).isUsingOAuth.bind(registry);
  return (provider: string, modelId: string): boolean => {
    const model = find(provider, modelId);
    return model !== undefined && model !== null && isUsingOAuth(model);
  };
}

export interface SpendMeter {
  /** Session spend so far, folding only the entries appended since the last call. */
  spend(
    entries: readonly unknown[],
    isOAuth: (provider: string, modelId: string) => boolean,
  ): number;
}

/**
 * Incremental accumulator over core `sessionCost`: folds only entries added
 * since the last call into a running total, avoiding an O(n^2) whole-session
 * rescan per tool call. Recomputes from scratch if the entry list ever shrinks.
 */
export function createSpendMeter(): SpendMeter {
  let cursor = 0;
  let accum = 0;
  return {
    spend(
      entries: readonly unknown[],
      isOAuth: (provider: string, modelId: string) => boolean,
    ): number {
      if (entries.length < cursor) {
        cursor = 0;
        accum = 0;
      }
      if (entries.length > cursor) {
        accum += sessionCost(entries.slice(cursor), isOAuth) ?? 0;
        cursor = entries.length;
      }
      return accum;
    },
  };
}

/**
 * Session API spend in dollars (OAuth-zeroed), 0 when unavailable — folded
 * incrementally through `meter` so a long session does not re-scan every session
 * entry on every tool call.
 */
function sessionSpend(ctx: ExtensionContext, meter: SpendMeter): number {
  const manager = (ctx as unknown as { sessionManager?: { getEntries?: () => readonly unknown[] } })
    .sessionManager;
  const entries = typeof manager?.getEntries === "function" ? manager.getEntries() : [];
  return meter.spend(entries, makeIsOAuth(ctx));
}

interface ToolCallLike {
  toolName: string;
  input: Record<string, unknown>;
}

/**
 * Read/search tools are exempt: a `read {path}` or `grep {pattern}` is
 * byte-identical input on every call, so an ordinary edit→verify→edit loop
 * re-reads the same path legitimately. Read-thrash without edits between is
 * already covered by drift's detour counter and scope's read-before-edit
 * gate — this guard's real target is a spinning non-read action.
 */
const READ_FAMILY = new Set(["read", "grep", "glob", "list"]);

export default function (pi: ExtensionAPI): void {
  // The detector's ring must persist across calls, so its size is read once,
  // lazily on the first call (the profile needs the session's cwd).
  let detector: LoopDetector | undefined;
  let repeatLimit = DEFAULT_LOOPGUARD_CONFIG.repeatLimit;
  const spendMeter = createSpendMeter();

  pi.on("tool_call", async (event, ctx) => {
    const typed = event as unknown as ToolCallLike;

    // Budget circuit-breaker first — a hard financial stop halts every call.
    const cap = readBudgetCap(readProfile(activeProfile()));
    if (cap !== undefined) {
      const spent = sessionSpend(ctx, spendMeter);
      if (spent >= cap) return { block: true, reason: budgetBlockReason(spent, cap) };
    }

    if (detector === undefined) {
      const config = readLoopguardConfig(ctx.cwd, (message) => {
        ctx.ui.notify(`sypi-loopguard: ${message}`, "warning");
      });
      repeatLimit = config.repeatLimit;
      detector = createLoopDetector(config.window, config.repeatLimit);
    }

    // Loop detector — block a near-duplicate once it has repeated enough. Read/
    // search calls are exempt: identical input yields different value after an
    // edit, so re-reading is not a loop.
    if (
      !READ_FAMILY.has(typed.toolName) &&
      detector.check(toolCallSignature(typed.toolName, typed.input))
    ) {
      return { block: true, reason: loopBlockReason(typed.toolName, repeatLimit) };
    }
    return undefined;
  });
}
