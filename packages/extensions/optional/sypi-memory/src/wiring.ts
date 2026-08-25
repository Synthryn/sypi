/**
 * sypi-memory/wiring: boundary-hook plumbing.
 *
 * Auto-capture, dream consolidation, and failure memory use host event hooks
 * that fire at session boundaries. This module wires them with injectable fakes
 * for tests and production defaults that resolve the host seams live: the
 * bounded query (`ctx.cheapQuery`) and effective profile
 * (`ctx.readScopedSettings`). The wiring stays out of `index.ts` to keep the
 * facade below the repository's size gate.
 */
import { join } from "node:path";
import {
  type ExtensionAPI,
  type ExtensionContext,
  extensionStateDir,
  projectStateKey,
} from "@synthryn/sypi-coding-agent/extension-api";

import {
  captureSession,
  type CaptureOptions,
  type CheapQueryFn,
  type MemoryDeps,
  type MessageLike as CaptureMessage,
  sessionIdOf,
} from "./capture.ts";
import { resolveMemoryRuntimeSettings } from "./config.ts";
import {
  acquireDreamLock,
  dreamConsolidate,
  dreamGateOpen,
  DREAM_STALE_LOCK_MS,
  readDreamState,
  releaseDreamLock,
  writeDreamState,
} from "./dream.ts";
import {
  commandKey,
  errorSnippet,
  type FailureEvent,
  type FailureStore,
  formatFailureHint,
  hashCommand,
  MAX_EVENTS,
  pairFailures,
} from "./failures.ts";
import { GLOBAL_NAMESPACE, type MemorySource } from "./store.ts";

/** Message customType for an injected failure-recurrence hint. */
export const FAILURE_HINT_TYPE = "sypi.memory.failure";

/** The namespaces a project reads from: its own slug plus the global bucket. */
export function namespacesFor(cwd: string): string[] {
  return [projectStateKey(cwd), GLOBAL_NAMESPACE];
}

/** The ctx slice the tool, command, and boundary hooks read. */
export type MemoryCtx = Pick<
  ExtensionContext,
  "cwd" | "isProjectTrusted" | "readScopedSettings" | "cheapQuery"
> & { sessionManager?: unknown };

export type MemoryDepsReader = (ctx: MemoryCtx) => Promise<MemoryDeps>;

/** Adapt the host's bounded query seam to the injectable cheap-query primitive. */
function hostCheapQuery(ctx: Pick<ExtensionContext, "cheapQuery">): CheapQueryFn {
  return async (prompt, opts) => {
    const query = ctx.cheapQuery;
    if (typeof query !== "function") return undefined;
    const result = await query({
      prompt,
      ...(opts?.system === undefined ? {} : { system: opts.system }),
    });
    if (result.status !== "ok") return undefined;
    const cap = opts?.maxChars ?? result.text.length;
    return result.text.length > cap ? result.text.slice(0, cap) : result.text;
  };
}

/**
 * Boundary auto-capture wiring. Injected so tests drive a fake
 * `cheapQuery` and gate without a real host. Unset fields default to the
 * production seams: the host's bounded query (`ctx.cheapQuery`) and the live
 * `memory.autoCapture` profile toggle. `enabled` is re-read per boundary so a
 * mid-session profile switch takes effect.
 */
export interface CaptureConfig {
  /** Injected query primitive; defaults to the host `ctx.cheapQuery` seam. */
  cheapQuery?: CheapQueryFn;
  /** Per-boundary gate; defaults to the live `memory.autoCapture` toggle. */
  enabled?: (cwd: string, projectTrusted: boolean) => boolean;
  now?: () => number;
}

/**
 * Grow the store at session boundaries from a rolling transcript buffer.
 * Off unless `enabled(ctx)` returns true.
 */
export function wireCapture(
  api: ExtensionAPI,
  getDeps: MemoryDepsReader,
  capture: CaptureConfig,
): void {
  let recent: readonly CaptureMessage[] = [];
  // A second `context` handler (registered after retrieval's) only observes:
  // it never patches messages, so it can't disturb injection order.
  api.on("context", (event, _ctx) => {
    recent = event.messages as readonly CaptureMessage[];
    return undefined;
  });
  const runCapture = async (ctx: MemoryCtx, trigger: string): Promise<void> => {
    const projectTrusted = ctx.isProjectTrusted();
    const active =
      capture.enabled === undefined
        ? resolveMemoryRuntimeSettings(ctx).autoCapture
        : capture.enabled(ctx.cwd, projectTrusted);
    if (!active || recent.length === 0) return;
    try {
      const deps = await getDeps(ctx);
      const sessionId = sessionIdOf(ctx);
      const source: MemorySource = {
        trigger,
        ...(sessionId !== undefined ? { sessionId } : {}),
      };
      const opts: CaptureOptions = {
        source,
        ...(capture.now === undefined ? {} : { now: capture.now }),
      };
      const query = capture.cheapQuery ?? hostCheapQuery(ctx);
      await captureSession(deps, query, ctx.cwd, recent, opts);
    } catch {
      // Best-effort: capture must never break a shutdown or a compaction.
    }
  };
  api.on("session_before_compact", async (_event, ctx) => {
    await runCapture(ctx, "capture:before_compact");
  });
  api.on("session_shutdown", async (_event, ctx) => {
    await runCapture(ctx, "capture:shutdown");
  });
}

/**
 * Dream consolidation wiring. Injected so tests drive a fake `cheapQuery`,
 * a controlled clock, and relaxed gate/lock thresholds without a real host.
 * Unset fields default to the production seams: the host's bounded query and
 * the live `memory.dream` profile toggle. `enabled` is re-read per boundary so
 * a mid-session profile switch takes effect.
 */
export interface DreamConfig {
  /** Injected query primitive; defaults to the host `ctx.cheapQuery` seam. */
  cheapQuery?: CheapQueryFn;
  /** Per-boundary gate; defaults to the live `memory.dream` toggle. */
  enabled?: (cwd: string, projectTrusted: boolean) => boolean;
  now?: () => number;
  minHours?: number;
  minSessions?: number;
  staleLockMs?: number;
}

/**
 * Curate the store at a session boundary once both gates open and the
 * stale-aware lock is taken, so two passes never overlap. Off unless
 * `enabled(ctx)`.
 */
export function wireDream(api: ExtensionAPI, getDeps: MemoryDepsReader, dream: DreamConfig): void {
  const now = dream.now ?? Date.now;
  const staleLockMs = dream.staleLockMs ?? DREAM_STALE_LOCK_MS;
  api.on("session_shutdown", async (_event, ctx) => {
    const projectTrusted = ctx.isProjectTrusted();
    const settings = resolveMemoryRuntimeSettings(ctx);
    const active =
      dream.enabled === undefined ? settings.dream : dream.enabled(ctx.cwd, projectTrusted);
    if (!active) return;
    try {
      const dir = extensionStateDir("memory");
      const statePath = join(dir, "dream-state.json");
      const lockPath = join(dir, "dream.lock");
      const nowMs = now();
      const ownerToken = acquireDreamLock(lockPath, nowMs, staleLockMs);
      if (ownerToken === undefined) return;
      try {
        const state = readDreamState(statePath);
        // Tick the session counter under the lock even when the gate stays shut.
        const ticked = { lastRunAt: state.lastRunAt, sessionsSinceRun: state.sessionsSinceRun + 1 };
        writeDreamState(statePath, ticked);
        if (
          !dreamGateOpen(ticked, nowMs, {
            minHours: dream.minHours ?? settings.dreamMinHours,
            minSessions: dream.minSessions ?? settings.dreamMinSessions,
          })
        )
          return;
        const deps = await getDeps(ctx);
        const query = dream.cheapQuery ?? hostCheapQuery(ctx);
        await dreamConsolidate(deps, query, namespacesFor(ctx.cwd), { now });
        writeDreamState(statePath, { lastRunAt: now(), sessionsSinceRun: 0 });
      } finally {
        releaseDreamLock(lockPath, ownerToken);
      }
    } catch {
      // Best-effort: dream must never break a shutdown.
    }
  });
}

/**
 * Failure-memory wiring. Always wired: standing cost is ~0 and no LLM is
 * involved. Injected so tests drive a controlled clock and a temp-path store.
 */
export interface FailureConfig {
  store: FailureStore;
  now?: () => number;
}

export function wireFailures(api: ExtensionAPI, failures: FailureConfig): void {
  const now = failures.now ?? Date.now;
  const { store } = failures;
  let events: FailureEvent[] = [];
  let seq = 0;
  // Hint each known-bad hash at most once per session, so a stubborn re-run is
  // reminded once, not spammed.
  const hinted = new Set<string>();

  // Log every tool result (zero LLM cost: a normalize + sha256 + push). Failures
  // carry a terse error snippet; successes are the fix candidates for pairing.
  api.on("tool_result", (event, _ctx) => {
    try {
      const key = commandKey(event.toolName, event.input);
      const seqNo = seq;
      seq += 1;
      events.push({
        toolName: event.toolName,
        key,
        hash: hashCommand(key),
        isError: event.isError,
        error: event.isError ? errorSnippet(event.content) : "",
        seq: seqNo,
      });
      if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS);
    } catch {
      // Best-effort bookkeeping: never disturb a tool result.
    }
    return undefined;
  });

  // Inject a hint ONLY when the proposed command's hash is a known past failure.
  api.on("tool_call", (event, ctx) => {
    try {
      const hash = hashCommand(commandKey(event.toolName, event.input));
      if (hinted.has(hash)) return undefined;
      const lesson = store.lookup(projectStateKey(ctx.cwd), hash);
      if (lesson === undefined) return undefined; // novel command, inject nothing
      hinted.add(hash);
      api.sendMessage({
        customType: FAILURE_HINT_TYPE,
        content: formatFailureHint(lesson),
        display: false,
        details: undefined,
      });
    } catch {
      // Best-effort: a hint must never block or break a tool call.
    }
    return undefined; // never block execution
  });

  // Pair + persist at the boundary the capture pass already owns. `unpaired`
  // failures are re-seeded so a fix that lands after a compaction still pairs.
  const flush = (cwd: string): void => {
    try {
      const { lessons, unpaired } = pairFailures(events);
      events = unpaired;
      store.record(projectStateKey(cwd), lessons, now());
    } catch {
      // Best-effort: failure memory must never break a boundary.
    }
  };
  api.on("session_before_compact", (_event, ctx) => {
    flush(ctx.cwd);
  });
  api.on("session_shutdown", (_event, ctx) => {
    flush(ctx.cwd);
  });
}
