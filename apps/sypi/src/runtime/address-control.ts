import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { failure, type RuntimeControl } from "./control.ts";

/** Reads what a meta address names through the runtime's `client.address.read` call. */
export function addressControl(
  request: (method: string, params: ControlObject) => Promise<unknown>,
): Pick<RuntimeControl, "readAddress" | "addressKinds"> {
  return {
    async readAddress(address) {
      try {
        const reply = (await request("client.address.read", { address })) as { text?: unknown };
        return typeof reply?.text === "string"
          ? { ok: true, text: reply.text }
          : { ok: false, reason: "the runtime sent an unreadable answer" };
      } catch (error) {
        return failure(error);
      }
    },
    async addressKinds() {
      try {
        const reply = (await request("client.address.kinds", {})) as { kinds?: unknown };
        return Array.isArray(reply?.kinds) &&
          reply.kinds.every((kind): kind is string => typeof kind === "string")
          ? reply.kinds
          : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
