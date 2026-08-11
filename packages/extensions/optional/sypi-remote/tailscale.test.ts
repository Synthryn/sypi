import { describe, expect, it } from "vitest";
import {
  classifyServePath,
  exposeWithTailscale,
  type TailscaleCommandResult,
} from "./src/tailscale.ts";

describe("remote private-tailnet exposure", () => {
  it("uses HTTPS Serve on the dedicated path without invoking public Funnel", async () => {
    const calls: string[][] = [];
    const runner = async (
      command: string,
      args: readonly string[],
    ): Promise<TailscaleCommandResult> => {
      calls.push([command, ...args]);
      if (args[0] === "status") {
        return { ok: true, stdout: '{"Self":{"DNSName":"node.example.ts.net"}}' };
      }
      if (args[0] === "serve" && args[1] === "status") {
        return { ok: true, stdout: '{"/other":"http://127.0.0.1:9000"}' };
      }
      return { ok: true, stdout: "" };
    };

    await expect(exposeWithTailscale(7337, "tailnet", runner)).resolves.toMatchObject({
      available: true,
      connected: true,
      url: "https://node.example.ts.net/sypi/",
    });
    expect(calls.at(-1)).toEqual([
      "tailscale",
      "serve",
      "--bg",
      "--yes",
      "--set-path",
      "/sypi",
      "http://127.0.0.1:7337",
    ]);
    expect(calls.flat()).not.toContain("funnel");
  });

  it("fails closed when another service owns the private path", async () => {
    expect(classifyServePath('{"/sypi":"http://127.0.0.1:9000"}', 7337)).toBe("collision");
    const calls: string[][] = [];
    const runner = async (
      command: string,
      args: readonly string[],
    ): Promise<TailscaleCommandResult> => {
      calls.push([command, ...args]);
      if (args[0] === "status") {
        return { ok: true, stdout: '{"Self":{"DNSName":"node.example.ts.net"}}' };
      }
      return { ok: true, stdout: '{"/sypi":"http://127.0.0.1:9000"}' };
    };

    await expect(exposeWithTailscale(7337, "tailnet", runner)).resolves.toMatchObject({
      available: true,
      connected: false,
      error: "tailscale Serve path /sypi is already owned by another service",
    });
    expect(calls).toHaveLength(2);
  });
});
