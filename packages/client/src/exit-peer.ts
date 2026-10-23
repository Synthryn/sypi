import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcParams,
} from "../../protocol/src/rpc-envelope.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";
import type { QuitChoice } from "../../runtime/src/service/quit-settings.ts";

export interface ExitPeer {
  state(): Promise<{ active: boolean; choice: QuitChoice }>;
  remember(choice: QuitChoice): Promise<void>;
  quit(behavior: Exclude<QuitChoice, null>): Promise<void>;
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
          result["choice"] !== "stop")
      )
        throw new Error("Invalid quit state");
      return { active: result["active"], choice: result["choice"] };
    },
    async remember(choice) {
      await call("client.runtime.quitChoice.set", { choice });
    },
    async quit(behavior) {
      await call("client.runtime.quit", { behavior });
    },
  };
}
