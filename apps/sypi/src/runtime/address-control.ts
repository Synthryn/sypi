import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { failure, type RuntimeControl } from "./control.ts";

function entriesOf(value: unknown): { path: string; detail: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (item === null || typeof item !== "object") return [];
    const { path, detail } = item as Record<string, unknown>;
    return typeof path === "string" && typeof detail === "string" ? [{ path, detail }] : [];
  });
}

/** Reads and lists meta addresses through the runtime's `client.address.*` calls. */
export function addressControl(
  request: (method: string, params: ControlObject) => Promise<unknown>,
): Pick<RuntimeControl, "readAddress" | "listAddresses"> {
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
    async listAddresses(kind) {
      try {
        const reply = (await request("client.address.list", { kind })) as {
          kinds?: unknown;
          entries?: unknown;
        };
        const kinds = Array.isArray(reply?.kinds)
          ? reply.kinds.filter((name): name is string => typeof name === "string")
          : [];
        return { ok: true, kinds, entries: entriesOf(reply?.entries) };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
