import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  classifyServePath,
  exposeWithTailscale,
  prepareTailscale,
  type TailscaleCommandResult,
  unexposeWithTailscale,
} from "./src/tailscale.ts";

function expectScopedCommands(calls: readonly (readonly string[])[]): void {
  expect(
    calls.some((call) => {
      const args = call.slice(1);
      return (
        args[0] === "funnel" ||
        args[0] === "route" ||
        args[0] === "dns" ||
        args[0] === "prefs" ||
        (args[0] === "serve" && args[1] === "reset")
      );
    }),
  ).toBe(false);
}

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
    expectScopedCommands(calls);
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
    expectScopedCommands(calls);
  });

  it("does not clean a pre-existing loopback mapping it did not create", async () => {
    const calls: string[][] = [];
    const runner = async (
      command: string,
      args: readonly string[],
    ): Promise<TailscaleCommandResult> => {
      calls.push([command, ...args]);
      if (args[0] === "status") {
        return { ok: true, stdout: '{"Self":{"DNSName":"node.example.ts.net"}}' };
      }
      return { ok: true, stdout: '{"/sypi":"http://127.0.0.1:7337","/notes":"http://notes"}' };
    };

    const exposure = await prepareTailscale(7337, "tailnet", runner);
    expect(exposure).toMatchObject({ ownsPath: false, status: { connected: true } });
    await unexposeWithTailscale(7337, "tailnet", exposure.ownsPath, runner);
    expect(calls).toHaveLength(2);
    expectScopedCommands(calls);
  });

  it("removes only the SyPi-owned path while preserving unrelated Serve mappings", async () => {
    let config = JSON.stringify({
      Web: {
        Handlers: {
          "/": "http://127.0.0.1:8080",
          "/notes": "http://127.0.0.1:9090",
        },
      },
    });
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
        return { ok: true, stdout: config };
      }
      if (args.at(-1) === "off") {
        config = JSON.stringify({
          Web: { Handlers: { "/": "http://127.0.0.1:8080", "/notes": "http://127.0.0.1:9090" } },
        });
        return { ok: true, stdout: "" };
      }
      config = JSON.stringify({
        Web: {
          Handlers: {
            "/": "http://127.0.0.1:8080",
            "/notes": "http://127.0.0.1:9090",
            "/sypi": "http://127.0.0.1:7337",
          },
        },
      });
      return { ok: true, stdout: "" };
    };

    const exposure = await prepareTailscale(7337, "tailnet", runner);
    expect(exposure.ownsPath).toBe(true);
    await expect(
      unexposeWithTailscale(7337, "tailnet", exposure.ownsPath, runner),
    ).resolves.toMatchObject({
      available: true,
      connected: false,
    });
    expect(config).toContain("/notes");
    expect(config).toContain("8080");
    expect(config).not.toContain("/sypi");
    expect(calls.at(-1)).toEqual([
      "tailscale",
      "serve",
      "--https=443",
      "--set-path",
      "/sypi",
      "off",
    ]);
    expectScopedCommands(calls);
  });

  it("rolls back a partially applied Serve path after command failure", async () => {
    let config = JSON.stringify({
      "/": "http://127.0.0.1:8080",
      "/notes": "http://127.0.0.1:9090",
    });
    const calls: string[][] = [];
    const runner = async (
      command: string,
      args: readonly string[],
    ): Promise<TailscaleCommandResult> => {
      calls.push([command, ...args]);
      if (args[0] === "status") {
        return { ok: true, stdout: '{"Self":{"DNSName":"node.example.ts.net"}}' };
      }
      if (args[0] === "serve" && args[1] === "status") return { ok: true, stdout: config };
      if (args.at(-1) === "off") {
        config = JSON.stringify({
          "/": "http://127.0.0.1:8080",
          "/notes": "http://127.0.0.1:9090",
        });
        return { ok: true, stdout: "" };
      }
      config = JSON.stringify({
        "/": "http://127.0.0.1:8080",
        "/notes": "http://127.0.0.1:9090",
        "/sypi": "http://127.0.0.1:7337",
      });
      return { ok: false, stdout: "", error: "serve rejected update" };
    };

    await expect(prepareTailscale(7337, "tailnet", runner)).resolves.toMatchObject({
      ownsPath: false,
      status: {
        connected: false,
        error: "serve rejected update",
      },
    });
    expect(config).not.toContain("/sypi");
    expect(config).toContain("/notes");
    expect(calls.at(-1)).toEqual([
      "tailscale",
      "serve",
      "--https=443",
      "--set-path",
      "/sypi",
      "off",
    ]);
    expectScopedCommands(calls);
  });

  it("does not remove an owned path after another service takes it over", async () => {
    let config = '{"/other":"http://127.0.0.1:9000"}';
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
        return { ok: true, stdout: config };
      }
      config = '{"/sypi":"http://127.0.0.1:7337"}';
      return { ok: true, stdout: "" };
    };

    const exposure = await prepareTailscale(7337, "tailnet", runner);
    expect(exposure.ownsPath).toBe(true);
    config = '{"/sypi":"http://127.0.0.1:9000"}';
    await expect(unexposeWithTailscale(7337, "tailnet", true, runner)).resolves.toMatchObject({
      connected: false,
      error: "tailscale Serve path /sypi could not be removed safely",
    });
    expect(calls.some((call) => call.at(-1) === "off")).toBe(false);
    expectScopedCommands(calls);
  });

  it("stops the loopback server before removing its private route", () => {
    const source = readFileSync(new URL("./src/server.ts", import.meta.url), "utf8");
    expect(source.indexOf("this.#server.closeAllConnections()")).toBeLessThan(
      source.lastIndexOf("await unexposeWithTailscale("),
    );
  });
});
