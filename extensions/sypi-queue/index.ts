/**
 * sypi-queue — a type-while-working queue, built the sypi way.
 *
 * While the agent is streaming you can keep typing; instead of the host's
 * native queue, sypi-queue captures input into two FIFO lanes:
 *   - steer/interrupt — delivered at the next tool boundary (`tool_result`),
 *     mid-run without killing the turn; `turn_end`/`agent_settled` are
 *     fail-safe flushes for a turn that ends with no further tools.
 *   - follow-up/queue — delivered once the whole run settles.
 * A watchdog force-flushes both lanes after `queue.watchdogMs` (default 2
 * min) if no boundary event ever fires. A bare line takes the profile's
 * `queue.defaultLane` (default "steer"); a leading `>>` forces follow-up
 * and `<<` forces steer.
 *
 * Delivery is fail-closed via the shared `sypi-core` helper: an
 * unconfirmed message is re-prepended to its lane, never silently dropped.
 * Uses only sanctioned Pi APIs — the input event seam, `sendUserMessage`,
 * and the status pill.
 *
 * Armed by default. Safe because the `input` seam is a whole-submission seam,
 * not a keystroke seam: the host emits it only from `AgentSession.prompt()`,
 * after its own slash commands and `!`bash have returned and after extension
 * commands have run, so `/q off` still lands mid-stream and an overlay prompt
 * or picker never reaches here at all. `queue.enabled: false` disarms.
 */
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@synthryn/sypi-coding-agent";
import {
  type DeliverAs,
  deliverBatch,
  type DeliverCtx,
  type DeliverPi,
  MessageDeliveryError,
} from "../../core/deliver.ts";
import {
  defaultLane,
  isQueueEnabled,
  migrateLegacyState,
  setQueueEnabled,
  watchdogMs,
} from "./store.ts";

const FOLLOWUP_PREFIX = ">>";
const STEER_PREFIX = "<<";

type LaneName = "steer" | "followUp";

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

/** Advertised on every listing, so the affordances are discoverable without docs. */
const LEGEND = ">> follow-up · << steer · /q cancel <n> · /q clear · /q off disarms";

export function listText(lanes: Lanes): string {
  if (lanes.steer.length === 0 && lanes.followUp.length === 0) return `queue: empty · ${LEGEND}`;
  const rows: string[] = [];
  let index = 1;
  for (const text of lanes.steer) rows.push(`${index++}. [steer] ${text}`);
  for (const text of lanes.followUp) rows.push(`${index++}. [follow-up] ${text}`);
  rows.push(LEGEND);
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

  // Flush watchdog: captured input must never wait forever on a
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

  // Fold the legacy persisted armed flag into the profile (idempotent,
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

  const handler = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    const trimmed = args.trim();
    const [verb, ...rest] = trimmed.split(/\s+/);
    switch (verb) {
      case "":
        ctx.ui.notify(listText(lanes), "info");
        return;
      case "on":
        setQueueEnabled(true, ctx.cwd);
        ctx.ui.notify("queue re-armed — input while working is captured", "info");
        return;
      case "off":
        setQueueEnabled(false, ctx.cwd);
        ctx.ui.notify("queue disarmed — input while working goes to the host queue", "info");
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
          ctx.ui.notify("usage: /queue cancel <n>", "warning");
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
        ctx.ui.notify(`unknown: /queue ${verb} — try off|on|clear|cancel <n>`, "warning");
    }
  };

  pi.registerCommand("queue", {
    description:
      "Type-while-working queue, on by default: /queue [off|on|clear|cancel <n>] — bare lists queued input",
    handler,
  });
  pi.registerCommand("q", { description: "Alias of /queue", handler });
}

export default function (pi: ExtensionAPI): void {
  registerQueue(pi);
}
