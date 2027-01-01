import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseSubscriptionPauses,
  type SubscriptionPauseView,
} from "../../../../packages/protocol/src/subscription-pause.ts";
import { record } from "./connect-shared.ts";
import type { NamedSession } from "./named-session.ts";

/** Where each runtime notification goes. */
export interface NoticeRoutes {
  /** A session event frame. */
  readonly frame: (frame: string) => void;
  readonly progress: (params: Record<string, unknown> | undefined) => void;
  /** Something the next workspace read reports. */
  readonly resync: (moved: boolean) => Promise<void>;
  readonly queue: (params: Record<string, unknown> | undefined) => void;
  readonly pauses: (pauses: readonly SubscriptionPauseView[]) => void;
  readonly context: () => void;
  /** A background job started or ended in some session. */
  readonly jobs: () => void;
  /** A call or cancel for the tools this connection declared. */
  readonly hostTool: (method: string, params: Record<string, unknown> | undefined) => void;
  readonly plugin: (method: string, params: Record<string, unknown> | undefined) => void;
}

/** Tool results, shell output, a deleted profile's fallback and approvals arrive with the readback. */
const READBACK: Readonly<Record<string, true>> = {
  "runtime.approval.pending": true,
  "runtime.approval.resolved": true,
  "runtime.session.terminal": true,
  "runtime.shell.updated": true,
  "runtime.window.moved": true,
  "runtime.command.approval.pending": true,
  "runtime.command.approval.resolved": true,
};

/** Sends each runtime notification on `connection` to its route; returns the unsubscribe. */
export function routeNotices(
  connection: { onFrame(listener: (frame: Uint8Array) => void): () => void },
  /** Told the new session of its own the runtime moved this private window to. */
  window: Pick<NamedSession, "started"> | undefined,
  routes: NoticeRoutes,
): () => void {
  return connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification") return;
    const params = record(envelope.params);
    if (envelope.method === "runtime.session.event" && typeof params?.["frame"] === "string") {
      routes.frame(params["frame"]);
    } else if (envelope.method === "runtime.session.progress") {
      routes.progress(params);
    } else if (READBACK[envelope.method] === true) {
      if (params?.["started"] === true && typeof params["sessionId"] === "string")
        window?.started(params["sessionId"]);
      void routes.resync(envelope.method === "runtime.window.moved");
    } else if (envelope.method === "runtime.queue.changed") {
      routes.queue(params);
    } else if (envelope.method === "runtime.subscription.pause") {
      const pauses = parseSubscriptionPauses(params?.["pauses"]);
      if (pauses !== undefined) routes.pauses(pauses);
    } else if (envelope.method === "runtime.jobs.changed") {
      routes.jobs();
    } else if (envelope.method.startsWith("runtime.context.")) {
      routes.context();
    } else if (
      envelope.method.startsWith("runtime.hosttools.") ||
      envelope.method === "runtime.mcp.approval.pending"
    ) {
      routes.hostTool(envelope.method, params);
    } else if (envelope.method.startsWith("runtime.plugin.")) {
      routes.plugin(envelope.method, params);
    }
  });
}
