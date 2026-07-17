/**
 * jardopi-queue — a type-while-working queue, built the jardopi way (T-195).
 *
 * While the agent is streaming you can keep typing; instead of the host's native
 * queue, an armed jardopi-queue captures that input into two FIFO lanes and
 * flushes each at the right boundary:
 *   • steer     — delivered at the next turn boundary (`turn_end`), mid-run.
 *   • follow-up — delivered once the whole run settles (`agent_settled`).
 * A leading `>>` routes a line to the follow-up lane; everything else steers.
 *
 * Delivery is FAIL-CLOSED via the shared `jardopi-core` helper (T-191): a message
 * the host never confirms is re-prepended to its lane and surfaced, never
 * silently dropped. Only SANCTIONED Pi APIs are used — the input event seam,
 * `sendUserMessage`, and the status pill — NO editor-instance monkeypatch and NO
 * ANSI frame extraction (host-drift hazard, see the `pi-host-version-drift`
 * lesson). Opt-in and default-off because it intercepts input.
 *
 * L1 (core only) · L2 (one `q` command, no model tool) · L3 (armed flag under
 * `jardopi/queue/`, lanes in memory only).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  type DeliverAs,
  deliverBatch,
  type DeliverCtx,
  type DeliverPi,
  MessageDeliveryError,
} from "../../core/index.ts";
import { isQueueEnabled, setQueueEnabled } from "./store.ts";

/** The prefix that routes a typed line to the follow-up lane. */
const FOLLOWUP_PREFIX = ">>";

type LaneName = "steer" | "followUp";

/** The two in-memory FIFO lanes for the active session. */
interface Lanes {
  steer: string[];
  followUp: string[];
}

/** Which lane a typed line belongs to, and the text with any prefix stripped. */
export function routeInput(text: string): { lane: LaneName; text: string } {
  if (text.startsWith(FOLLOWUP_PREFIX)) {
    return { lane: "followUp", text: text.slice(FOLLOWUP_PREFIX.length).trim() };
  }
  return { lane: "steer", text };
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
  };

  // Capture interactive input while the agent streams; idle input is a normal turn.
  pi.on("input", (event, ctx) => {
    if (event.source !== "interactive") return { action: "continue" };
    if (!isQueueEnabled()) return { action: "continue" };
    if (event.streamingBehavior === undefined) return { action: "continue" };
    const routed = routeInput(event.text);
    if (routed.text === "") return { action: "continue" };
    lanes[routed.lane].push(routed.text);
    updatePill(ctx);
    ctx.ui.notify(`queued (${routed.lane === "followUp" ? "follow-up" : "steer"})`, "info");
    return { action: "handled" };
  });

  // Steer lane lands at the next turn boundary.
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
          setQueueEnabled(true);
          ctx.ui.notify("queue armed — input while working is captured", "info");
          return;
        case "off":
          setQueueEnabled(false);
          ctx.ui.notify("queue disarmed", "info");
          return;
        case "clear":
          lanes.steer.length = 0;
          lanes.followUp.length = 0;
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
