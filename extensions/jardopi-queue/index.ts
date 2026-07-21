/**
 * jardopi-queue — a type-while-working queue, built the jardopi way.
 *
 * While the agent is streaming you can keep typing; instead of the host's native
 * queue, an armed jardopi-queue captures that input into two FIFO lanes and
 * flushes each at the right boundary:
 *   • steer / interrupt — delivered at the next TOOL boundary (`tool_result`),
 *     between a tool finishing and the next LLM call, mid-run and without killing
 *     the turn; `turn_end` + `agent_settled` are fail-safe flushes for a turn
 *     that ends with no further tools.
 *   • follow-up / queue — delivered once the whole run settles (`agent_settled`).
 * A flush WATCHDOG backstops both lanes: a wedged stream that never emits a
 * boundary event force-flushes captured input after `queue.watchdogMs`
 * (default 2 min), so the queue can never eat input permanently (T-303).
 * Two-lane steer: a bare line takes the profile's `queue.defaultLane`
 * (default "steer"); a leading `>>` forces the follow-up (queue) lane and a
 * leading `<<` forces the steer (interrupt) lane, so either lane is one keystroke
 * away regardless of the default.
 *
 * Delivery is FAIL-CLOSED via the shared `jardopi-core` helper: a message
 * the host never confirms is re-prepended to its lane and surfaced, never
 * silently dropped. Only SANCTIONED Pi APIs are used — the input event seam,
 * `sendUserMessage`, and the status pill — NO editor-instance monkeypatch and NO
 * ANSI frame extraction (host-drift hazard, see the `pi-host-version-drift`
 * lesson). Opt-in and default-off because it intercepts input.
 *
 * L1 (core only) · L2 (one `q` command, no model tool) · L3 (armed flag is the
 * profile's `queue.enabled` — `/q on|off` is a fast toggle over it; the legacy
 * `jardopi/queue/state.json` flag is migration-read only — lanes in memory only).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  type DeliverAs,
  deliverBatch,
  type DeliverCtx,
  type DeliverPi,
  MessageDeliveryError,
} from "../../core/index.ts";
import {
  defaultLane,
  isQueueEnabled,
  migrateLegacyState,
  setQueueEnabled,
  watchdogMs,
} from "./store.ts";

/** The prefix that forces a typed line into the follow-up (queue) lane. */
const FOLLOWUP_PREFIX = ">>";

/** The prefix that forces a typed line into the steer (interrupt) lane. */
const STEER_PREFIX = "<<";

type LaneName = "steer" | "followUp";

/** The two in-memory FIFO lanes for the active session. */
interface Lanes {
  steer: string[];
  followUp: string[];
}

/**
 * Which lane a typed line belongs to, and the text with any prefix stripped. An
 * explicit `>>`/`<<` marker always wins; an unmarked line takes `fallback` (the
 * profile default), which defaults to "steer" for backward compatibility.
 */
export function routeInput(
  text: string,
  fallback: LaneName = "steer",
): { lane: LaneName; text: string } {
  if (text.startsWith(FOLLOWUP_PREFIX)) {
    return { lane: "followUp", text: text.slice(FOLLOWUP_PREFIX.length).trim() };
  }
  if (text.startsWith(STEER_PREFIX)) {
    return { lane: "steer", text: text.slice(STEER_PREFIX.length).trim() };
  }
  return { lane: fallback, text };
}

/** The status-pill summary for the current lane depths, or undefined when empty. */
export function pillText(lanes: Lanes): string | undefined {
  const parts: string[] = [];
  if (lanes.steer.length > 0) parts.push(`${lanes.steer.length} steer`);
  if (lanes.followUp.length > 0) parts.push(`${lanes.followUp.length} follow-up`);
  return parts.length === 0 ? undefined : `queue: ${parts.join(", ")}`;
}

/** A one-block readable listing of both lanes for `/q`. */
export function listText(lanes: Lanes): string {
  if (lanes.steer.length === 0 && lanes.followUp.length === 0) return "queue: empty";
  const rows: string[] = [];
  let index = 1;
  for (const text of lanes.steer) rows.push(`${index++}. [steer] ${text}`);
  for (const text of lanes.followUp) rows.push(`${index++}. [follow-up] ${text}`);
  return rows.join("\n");
}

/** Remove the 1-based nth item across the combined steer-then-follow-up order. */
export function cancelAt(lanes: Lanes, position: number): string | undefined {
  if (position < 1) return undefined;
  if (position <= lanes.steer.length) return lanes.steer.splice(position - 1, 1)[0];
  const followIndex = position - lanes.steer.length - 1;
  if (followIndex < lanes.followUp.length) return lanes.followUp.splice(followIndex, 1)[0];
  return undefined;
}

/** Wire the queue onto injected seams. Exposed for testing; the default export
 *  supplies the live pi. */
export function registerQueue(pi: ExtensionAPI): void {
  const lanes: Lanes = { steer: [], followUp: [] };
  const deliverPi: DeliverPi = {
    sendUserMessage: (content, options) => pi.sendUserMessage(content, options),
  };

  const updatePill = (ctx: ExtensionContext): void => {
    ctx.ui.setStatus("queue", pillText(lanes));
  };

  // Flush watchdog (T-303): captured input must never wait forever on a
  // boundary event a wedged stream will not emit. The clock starts at the first
  // capture into an empty queue, is cleared once both lanes drain, and on fire
  // force-flushes both lanes (re-arming while anything is still queued), so
  // input reaches the host within `queue.watchdogMs` even if tool_result /
  // turn_end / agent_settled never arrive.
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const clearWatchdog = (): void => {
    if (watchdog === undefined) return;
    clearTimeout(watchdog);
    watchdog = undefined;
  };

  const clearWatchdogIfDrained = (): void => {
    if (lanes.steer.length === 0 && lanes.followUp.length === 0) clearWatchdog();
  };

  /** Flush one lane FIFO, fail-closed; a non-accept re-prepends the remainder. */
  const flush = async (
    lane: LaneName,
    ctx: ExtensionContext,
    deliverAs: DeliverAs,
  ): Promise<void> => {
    const bucket = lanes[lane];
    if (bucket.length === 0) return;
    const batch = bucket.splice(0, bucket.length);
    try {
      await deliverBatch(deliverPi, ctx as DeliverCtx, batch, { deliverAs });
    } catch (error) {
      if (error instanceof MessageDeliveryError) {
        bucket.unshift(...error.remaining);
        ctx.ui.notify(
          `queue: ${error.remaining.length} ${lane} message(s) not delivered — kept queued`,
          "warning",
        );
      } else {
        throw error;
      }
    }
    updatePill(ctx);
    clearWatchdogIfDrained();
  };

  const fireWatchdog = async (ctx: ExtensionContext, delay: number): Promise<void> => {
    ctx.ui.notify(
      `queue: no stream boundary within ${Math.round(delay / 1000)}s — flushing queued input`,
      "warning",
    );
    await flush("steer", ctx, "steer");
    await flush("followUp", ctx, "followUp");
    // A failed (requeued) delivery re-arms so input is never stranded for good.
    if (lanes.steer.length > 0 || lanes.followUp.length > 0) armWatchdog(ctx);
  };

  const armWatchdog = (ctx: ExtensionContext): void => {
    if (watchdog !== undefined) return; // the first queued item's clock is running
    const delay = watchdogMs(ctx.cwd);
    watchdog = setTimeout(() => {
      watchdog = undefined;
      fireWatchdog(ctx, delay).catch((error: unknown) => {
        ctx.ui.notify(`queue: watchdog flush failed — ${String(error)}`, "error");
      });
    }, delay);
    if (typeof watchdog.unref === "function") watchdog.unref();
  };

  // Fold the pre-T-303 persisted armed flag into the profile (idempotent,
  // never-clobber; see store.migrateLegacyState).
  pi.on("session_start", (_event, ctx) => {
    migrateLegacyState(ctx.cwd);
  });

  // Capture interactive input while the agent streams; idle input is a normal turn.
  pi.on("input", (event, ctx) => {
    if (event.source !== "interactive") return { action: "continue" };
    if (!isQueueEnabled(ctx.cwd)) return { action: "continue" };
    if (event.streamingBehavior === undefined) return { action: "continue" };
    const routed = routeInput(event.text, defaultLane(ctx.cwd));
    if (routed.text === "") return { action: "continue" };
    lanes[routed.lane].push(routed.text);
    armWatchdog(ctx);
    updatePill(ctx);
    ctx.ui.notify(`queued (${routed.lane === "followUp" ? "follow-up" : "steer"})`, "info");
    return { action: "handled" };
  });

  // Steer (interrupt) lane lands at the next TOOL boundary — between a tool
  // finishing and the next LLM call. Deterministic and bounded: the very
  // next tool_result empties the lane, and an empty lane makes this a no-op with
  // no I/O, so it never modifies the passing-through result nor kills the turn.
  pi.on("tool_result", async (_event, ctx) => {
    await flush("steer", ctx, "steer");
  });

  // Fail-safe: a turn that ends with no further tools still drains the steer lane
  // at the turn boundary rather than stranding it until the run settles.
  pi.on("turn_end", async (_event, ctx) => {
    await flush("steer", ctx, "steer");
  });

  // Follow-up (and any leftover steer) lands once the run fully settles.
  pi.on("agent_settled", async (_event, ctx) => {
    await flush("steer", ctx, "steer");
    await flush("followUp", ctx, "followUp");
  });

  pi.registerCommand("q", {
    description: "Type-while-working queue: /q [on|off|clear|cancel <n>] — bare lists queued input",
    handler: async (args, ctx): Promise<void> => {
      const trimmed = args.trim();
      const [verb, ...rest] = trimmed.split(/\s+/);
      switch (verb) {
        case "":
          ctx.ui.notify(listText(lanes), "info");
          return;
        case "on":
          setQueueEnabled(true, ctx.cwd);
          ctx.ui.notify("queue armed — input while working is captured", "info");
          return;
        case "off":
          setQueueEnabled(false, ctx.cwd);
          ctx.ui.notify("queue disarmed", "info");
          return;
        case "clear":
          lanes.steer.length = 0;
          lanes.followUp.length = 0;
          clearWatchdog();
          updatePill(ctx);
          ctx.ui.notify("queue cleared", "info");
          return;
        case "cancel": {
          const position = Number.parseInt(rest[0] ?? "", 10);
          if (Number.isNaN(position)) {
            ctx.ui.notify("usage: /q cancel <n>", "warning");
            return;
          }
          const removed = cancelAt(lanes, position);
          clearWatchdogIfDrained();
          updatePill(ctx);
          ctx.ui.notify(
            removed === undefined ? `no queued item ${position}` : `cancelled: ${removed}`,
            removed === undefined ? "warning" : "info",
          );
          return;
        }
        default:
          ctx.ui.notify(`unknown: /q ${verb} — try on|off|clear|cancel <n>`, "warning");
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerQueue(pi);
}
