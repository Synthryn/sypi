import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../packages/protocol/src/rpc-envelope.ts";
import type { RuntimeContext } from "../../packages/runtime/src/service/application/context.ts";
import type * as RouterModule from "../../packages/runtime/src/service/application/dispatch/router.ts";

// Kept free of runtime imports: a router mock factory loads it while the application is still importing.
/**
 * Saved resets are never spent by an internal path. Every re-entry hard-codes its method, so a test
 * file mocks the router module with `probedRouter`: before each `client.session.submit` /
 * `client.queue.remove` goes through, a real `client.account.spendReset` is sent with the SAME
 * principal, connection id and re-entry marker, and the answer is recorded. The call then runs unchanged.
 *
 * The probe first makes the connection a controlling user window when it is not one. An internal
 * connection (a wake, a channel) is refused anyway for not being a window, which would hide a
 * dropped marker; armed, only the marker can refuse it.
 */
export const seam = {
  ctx: undefined as RuntimeContext | undefined,
  credential: "",
  probes: [] as Probe[],
};
export type Probe = {
  method: string;
  connectionId: string;
  reentry: true | undefined;
  /** Whether the probe had to make the connection a controlling window to be a fair test. */
  armed: boolean;
  reply: RpcEnvelope;
};

export function probedRouter(real: typeof RouterModule): typeof RouterModule {
  return {
    ...real,
    installDispatchCore(ctx: RuntimeContext) {
      real.installDispatchCore(ctx);
      const inner = ctx.dispatchCore;
      seam.ctx = ctx;
      ctx.dispatchCore = async (frame, principal, sendFrame, connectionId, reentry) => {
        const call = parseRpcEnvelope(frame);
        if (
          seam.credential &&
          call.kind === "request" &&
          (call.method === "client.session.submit" || call.method === "client.queue.remove")
        ) {
          const spend = encodeRpcRequest("client.account.spendReset", "probe", {
            accountId: seam.credential,
            creditId: "g1",
            confirm: true,
          });
          const armed = !ctx.controllingUsers.has(connectionId);
          if (armed) ctx.controllingUsers.add(connectionId);
          try {
            const answer = await inner(spend, principal, sendFrame, connectionId, reentry);
            if (answer)
              seam.probes.push({
                method: call.method,
                connectionId,
                reentry,
                armed,
                reply: parseRpcEnvelope(answer),
              });
          } finally {
            if (armed) ctx.controllingUsers.delete(connectionId);
          }
        }
        return inner(frame, principal, sendFrame, connectionId, reentry);
      };
    },
  };
}

export const REFUSED = { kind: "response", error: { code: -32001 } };
export const RESET = { kind: "response", result: { outcome: "reset" } };
