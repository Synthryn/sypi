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
import { extensionStateDir, projectStateKey } from "@synthryn/sypi-coding-agent/extension-api";
import { captureSession, sessionIdOf } from "./capture.js";
import { resolveMemoryRuntimeSettings } from "./config.js";
import {
  acquireDreamLock,
  dreamConsolidate,
  dreamGateOpen,
  DREAM_STALE_LOCK_MS,
  readDreamState,
  releaseDreamLock,
  writeDreamState,
} from "./dream.js";
import {
  commandKey,
  errorSnippet,
  formatFailureHint,
  hashCommand,
  MAX_EVENTS,
  pairFailures,
} from "./failures.js";
import { GLOBAL_NAMESPACE } from "./store.js";
/** Message customType for an injected failure-recurrence hint. */
export const FAILURE_HINT_TYPE = "sypi.memory.failure";
/** The namespaces a project reads from: its own slug plus the global bucket. */
export function namespacesFor(cwd) {
  return [projectStateKey(cwd), GLOBAL_NAMESPACE];
}
/** Adapt the host's bounded query seam to the injectable cheap-query primitive. */
function hostCheapQuery(ctx) {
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
 * Grow the store at session boundaries from a rolling transcript buffer.
 * Off unless `enabled(ctx)` returns true.
 */
export function wireCapture(api, getDeps, capture) {
  let recent = [];
  // A second `context` handler (registered after retrieval's) only observes:
  // it never patches messages, so it can't disturb injection order.
  api.on("context", (event, _ctx) => {
    recent = event.messages;
    return undefined;
  });
  const runCapture = async (ctx, trigger) => {
    const projectTrusted = ctx.isProjectTrusted();
    const active =
      capture.enabled === undefined
        ? resolveMemoryRuntimeSettings(ctx).autoCapture
        : capture.enabled(ctx.cwd, projectTrusted);
    if (!active || recent.length === 0) return;
    try {
      const deps = await getDeps(ctx);
      const sessionId = sessionIdOf(ctx);
      const source = {
        trigger,
        ...(sessionId !== undefined ? { sessionId } : {}),
      };
      const opts = {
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
 * Curate the store at a session boundary once both gates open and the
 * stale-aware lock is taken, so two passes never overlap. Off unless
 * `enabled(ctx)`.
 */
export function wireDream(api, getDeps, dream) {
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
export function wireFailures(api, failures) {
  const now = failures.now ?? Date.now;
  const { store } = failures;
  let events = [];
  let seq = 0;
  // Hint each known-bad hash at most once per session, so a stubborn re-run is
  // reminded once, not spammed.
  const hinted = new Set();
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
  const flush = (cwd) => {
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
