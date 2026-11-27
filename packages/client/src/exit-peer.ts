import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcParams,
} from "../../protocol/src/rpc-envelope.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";
import type { QuitChoice } from "../../runtime/src/service/quit-settings.ts";

export interface ExitPeer {
  /** `approvalWaitMinutes`: how long a run waiting on an approval outlives the client (0: for ever), null when none waits. */
  state(): Promise<{ active: boolean; choice: QuitChoice; approvalWaitMinutes: number | null }>;
  remember(choice: QuitChoice): Promise<void>;
  quit(behavior: Exclude<QuitChoice, null>): Promise<void>;
  /**
   * Ask the runtime to exit once this client detaches, so another can serve a different workspace.
   * Refused, with the reason, while a run is active or queued or another client is attached.
   */
  retire(): Promise<
    { readonly status: "retiring" } | { readonly status: "busy"; readonly reason: string }
  >;
}

export function createExitPeer(connection: PrivateLocalConnection): ExitPeer {
  let sequence = 0;
  async function call(method: string, params: RpcParams) {
    const id = `quit-${++sequence}`;
    const response = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, id, params)),
    );
    if (response.kind !== "response" || response.id !== id)
      throw new Error("Invalid quit response");
    if ("error" in response) throw new Error(response.error.message);
    return response.result;
  }
  return {
    async state() {
      const result: unknown = await call("client.runtime.quitState", {});
      if (
        result === null ||
        Array.isArray(result) ||
        typeof result !== "object" ||
        !("active" in result) ||
        !("choice" in result) ||
        typeof result["active"] !== "boolean" ||
        (result["choice"] !== null &&
          result["choice"] !== "continue" &&
          result["choice"] !== "stop") ||
        !("approvalWaitMinutes" in result) ||
        (result["approvalWaitMinutes"] !== null &&
          typeof result["approvalWaitMinutes"] !== "number")
      )
        throw new Error("Invalid quit state");
      return {
        active: result["active"],
        choice: result["choice"],
        approvalWaitMinutes: result["approvalWaitMinutes"],
      };
    },
    async remember(choice) {
      await call("client.runtime.quitChoice.set", { choice });
    },
    async quit(behavior) {
      await call("client.runtime.quit", { behavior });
    },
    async retire() {
      const result: unknown = await call("client.runtime.retire", {});
      if (result === null || typeof result !== "object") throw new Error("Invalid retire receipt");
      if (Reflect.get(result, "status") === "retiring") return { status: "retiring" };
      const reason: unknown = Reflect.get(result, "reason");
      if (Reflect.get(result, "status") === "busy" && typeof reason === "string")
        return { status: "busy", reason };
      throw new Error("Invalid retire receipt");
    },
  };
}
