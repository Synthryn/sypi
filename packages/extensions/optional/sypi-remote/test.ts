import { webcrypto } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarness } from "../../../../test/harness.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import registerRemote from "./src/index.ts";
import { RemoteEventHub } from "./src/events.ts";
import { listFiles, readProjectFile, sensitivePath, writeProjectFile } from "./src/files.ts";
import { signedRoutePath } from "./src/http.ts";
import { canonicalRequest, createDevice, PairingTickets, RequestVerifier } from "./src/security.ts";
import { terminalOutputChunks } from "./src/terminal.ts";
import {
  classifyServePath,
  exposeWithTailscale,
  type TailscaleCommandResult,
} from "./src/tailscale.ts";

const temporaryRoots: string[] = [];

function incomingRequest(url: string): IncomingMessage {
  return { url } as IncomingMessage;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("remote extension", () => {
  it("registers the command and live event loop through the extension harness", async () => {
    const harness = createHarness();
    try {
      await harness.load(registerRemote);
      expect(harness.commands.has("remote")).toBe(true);
      await harness.commands.get("remote")?.handler("status", harness.ctx);
      expect(harness.notifications.at(-1)?.message).toBe("remote: stopped");
      await expect(
        harness.emit("session_start", { type: "session_start", reason: "startup" }),
      ).resolves.toEqual([undefined]);
      await expect(
        harness.emit("message_update", { type: "message_update", delta: "hello" }),
      ).resolves.toEqual([undefined]);
    } finally {
      harness.cleanup();
    }
  });

  it("uses single-use expiring pairing tickets", () => {
    const tickets = new PairingTickets();
    const ticket = tickets.issue(1_000);
    expect(tickets.consume(ticket.value, ticket.expiresAt)).toBe(true);
    expect(tickets.consume(ticket.value, ticket.expiresAt)).toBe(false);
    const expired = tickets.issue(1_000);
    expect(tickets.consume(expired.value, expired.expiresAt + 1)).toBe(false);
  });

  it("delivers transient updates live without retaining them for replay", () => {
    const events = new RemoteEventHub();
    events.publish("message.updated", { partial: "one" });
    events.publish("message.ended", { content: "done" });
    const writes: string[] = [];
    const response = {
      destroy: vi.fn<() => void>(),
      once: vi.fn<() => void>(),
      write: vi.fn<(value: string) => boolean>((value: string) => {
        writes.push(value);
        return true;
      }),
      writeHead: vi.fn<() => void>(),
    } as unknown as ServerResponse;
    events.open(response, "device", 0);
    expect(writes.join("")).not.toContain("message.updated");
    expect(writes.join("")).toContain("message.ended");
    events.publish("tool.updated", { partial: "two" });
    expect(writes.join("")).toContain("tool.updated");
    events.close();
  });

  it("accepts one signed request and rejects its replay", async () => {
    const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    const publicKey = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
    const device = createDevice("phone", publicKey, new Date(10_000));
    const body = Buffer.from('{"hello":"world"}');
    const timestamp = "10000";
    const nonce = "abcdefghijklmnop";
    const path = "/api/messages";
    const signature = await webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      Buffer.from(canonicalRequest("POST", path, timestamp, nonce, body), "utf8"),
    );
    const request = {
      method: "POST",
      headers: {
        "x-sypi-device": device.id,
        "x-sypi-timestamp": timestamp,
        "x-sypi-nonce": nonce,
        "x-sypi-signature": Buffer.from(signature).toString("base64url"),
      },
    } as unknown as IncomingMessage;
    const verifier = new RequestVerifier();
    expect(await verifier.verify(request, path, body, [device], 10_000)).toMatchObject({ device });
    expect(await verifier.verify(request, path, body, [device], 10_000)).toBeUndefined();
  });

  it("signs the same API path at root and behind the private mount", () => {
    expect(signedRoutePath(incomingRequest("/api/snapshot?after=1"))).toBe("/api/snapshot?after=1");
    expect(signedRoutePath(incomingRequest("/sypi/api/snapshot?after=1"))).toBe(
      "/api/snapshot?after=1",
    );
  });

  it("guards project files with containment, etags, and sensitive acknowledgement", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-remote-files-"));
    temporaryRoots.push(root);
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "app.ts"), "one\n");
    const opened = readProjectFile(root, "src/app.ts");
    const written = writeProjectFile(root, "src/app.ts", "two\n", opened.etag, false);
    expect(written.content).toBe("two\n");
    expect(() => writeProjectFile(root, "src/app.ts", "three\n", opened.etag, false)).toThrow(
      "file changed",
    );
    expect(() => readProjectFile(root, "../outside")).toThrow("path leaves");
    writeFileSync(join(root, ".env"), "TOKEN=secret\n");
    const secret = readProjectFile(root, ".env");
    expect(sensitivePath(".env")).toBe(true);
    expect(() => writeProjectFile(root, ".env", "TOKEN=next\n", secret.etag, false)).toThrow(
      "explicit confirmation",
    );
    writeFileSync(join(root, "invalid-utf8.txt"), Buffer.from([0xff, 0xfe]));
    expect(() => readProjectFile(root, "invalid-utf8.txt")).toThrow("binary files");
  });

  it.skipIf(process.platform === "win32")(
    "sorts before applying the directory bound and ignores outside symlinks",
    () => {
      const root = mkdtempSync(join(tmpdir(), "sypi-remote-files-"));
      const outside = mkdtempSync(join(tmpdir(), "sypi-remote-outside-"));
      temporaryRoots.push(root, outside);
      for (let index = 0; index <= 500; index += 1) {
        writeFileSync(join(root, `file-${String(index).padStart(3, "0")}.txt`), "ok\n");
      }
      symlinkSync(outside, join(root, "outside-link"));

      const rows = listFiles(root, "");
      expect(rows).toHaveLength(500);
      expect(rows[0]?.name).toBe("file-000.txt");
      expect(rows.at(-1)?.name).toBe("file-499.txt");
      expect(rows.some((row) => row.name === "outside-link")).toBe(false);
    },
  );

  it("keeps large and multibyte terminal bursts lossless under event limits", () => {
    const text = `${"a".repeat(20_000)}${"🚀漢".repeat(5_000)}`;
    const chunks = terminalOutputChunks(text, 1_024);
    expect(chunks.join("")).toBe(text);
    expect(chunks.every((chunk) => Buffer.byteLength(chunk, "utf8") <= 1_024)).toBe(true);
    expect(chunks.length).toBeGreaterThan(20);
  });

  it("never overwrites an unrelated private Serve path", () => {
    expect(classifyServePath("{}", 7337)).toBe("available");
    expect(classifyServePath('{"/sypi":"http://127.0.0.1:7337"}', 7337)).toBe("owned");
    expect(classifyServePath('{"/sypi":"http://127.0.0.1:9000"}', 7337)).toBe("collision");
    expect(classifyServePath('{"/sypi/":"http://127.0.0.1:9000"}', 7337)).toBe("collision");
    expect(
      classifyServePath(
        '{"/sypi":"https://other-host.example","/other":"http://127.0.0.1:7337"}',
        7337,
      ),
    ).toBe("collision");
    expect(classifyServePath('{"/sypi":', 7337)).toBe("collision");
    expect(classifyServePath('{"\\u002fsypi":null}', 7337)).toBe("collision");
  });

  it("fails closed when Serve state cannot be inspected", async () => {
    const calls: string[][] = [];
    const runner = async (
      command: string,
      args: readonly string[],
    ): Promise<TailscaleCommandResult> => {
      calls.push([command, ...args]);
      if (args[0] === "status") {
        return { ok: true, stdout: '{"Self":{"DNSName":"node.example.ts.net"}}' };
      }
      return { ok: false, stdout: "", error: "permission denied" };
    };

    await expect(exposeWithTailscale(7337, "tailnet", runner)).resolves.toMatchObject({
      available: true,
      connected: false,
      error: "tailscale Serve status unavailable: permission denied",
    });
    await expect(
      exposeWithTailscale(7337, "tailnet", async (_command, args) => {
        if (args[0] === "status") {
          return { ok: true, stdout: '{"Self":{"DNSName":"node.example.ts.net"}}' };
        }
        return { ok: true, stdout: '{"/sypi":"http://127.0.0.1:9000"}' };
      }),
    ).resolves.toEqual({
      available: true,
      connected: false,
      error: "tailscale Serve path /sypi is already owned by another service",
    });
    expect(calls).toEqual([
      ["tailscale", "status", "--json"],
      ["tailscale", "serve", "status", "--json"],
    ]);
    expect(calls.flat()).not.toContain("funnel");
  });

  it("only adds the dedicated path after inspecting existing Serve state", async () => {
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
});
