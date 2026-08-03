import { describe, expect, it, vi } from "vitest";
import { RpcClient } from "../src/modes/rpc/rpc-client.ts";

type RpcClientPrivate = {
  send: (command: { type: string }) => Promise<unknown>;
  getData: (response: unknown) => unknown;
};

describe("RpcClient clone", () => {
  it("sends the clone RPC command", async () => {
    const client = new RpcClient();
    const privateClient = client as unknown as RpcClientPrivate;
    const send = vi.fn<() => Promise<unknown>>(async () => ({
      type: "response",
      command: "clone",
      success: true,
      data: { cancelled: false },
    }));
    privateClient.send = send;
    privateClient.getData = (response: unknown): unknown => {
      return (response as { data: unknown }).data;
    };

    const result = await client.clone();

    expect(send).toHaveBeenCalledWith({ type: "clone" });
    expect(result).toEqual({ cancelled: false });
  });
});
