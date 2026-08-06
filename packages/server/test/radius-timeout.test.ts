import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RADIUS_REQUEST_TIMEOUT_MS, RadiusPresence } from "../src/radius.ts";
import { saveMachine } from "../src/storage.ts";

interface FetchInit {
  signal?: AbortSignal;
}

type FetchStub = (input: unknown, init?: FetchInit) => Promise<Response>;

const previousEnv = {
  serverDir: process.env.SYPI_SERVER_DIR,
  agentDir: process.env.SYPI_CODING_AGENT_DIR,
  apiKey: process.env.RADIUS_API_KEY,
  serverUrl: process.env.SYPI_RADIUS_SERVER_URL,
};
const tempDirs: string[] = [];

/** Accepts the request and never answers, the way a blackholed endpoint does. */
function stallingFetch(): FetchStub {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(init.signal?.reason as Error);
      });
    });
}

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-server-radius-test-"));
  tempDirs.push(directory);
  process.env.SYPI_SERVER_DIR = join(directory, "server");
  // Keeps the credential read inside the temp tree instead of ~/.sypi.
  process.env.SYPI_CODING_AGENT_DIR = join(directory, "agent");
  process.env.RADIUS_API_KEY = "test-only-key";
  process.env.SYPI_RADIUS_SERVER_URL = "http://radius.invalid/v1/";
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const [name, value] of [
    ["SYPI_SERVER_DIR", previousEnv.serverDir],
    ["SYPI_CODING_AGENT_DIR", previousEnv.agentDir],
    ["RADIUS_API_KEY", previousEnv.apiKey],
    ["SYPI_RADIUS_SERVER_URL", previousEnv.serverUrl],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

describe("radius request deadline", () => {
  // `fetch` applies no deadline of its own, so without this one a blackholed
  // endpoint hangs boot (serve awaits start) with no bound at all.
  it("fails registration instead of hanging boot forever", async () => {
    vi.stubGlobal("fetch", stallingFetch());
    const presence = new RadiusPresence();

    const started = presence.start();
    const advanced = vi.advanceTimersByTimeAsync(RADIUS_REQUEST_TIMEOUT_MS);

    await expect(started).rejects.toThrow(/timed out after/);
    await advanced;
  });

  // The same deadline has to cover shutdown, which awaits `stop` before the
  // process can exit.
  it("fails the disconnect on shutdown instead of hanging it", async () => {
    saveMachine({ id: "m1", createdAt: "2026-01-01T00:00:00.000Z" });
    vi.stubGlobal(
      "fetch",
      vi
        .fn<FetchStub>()
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: "m1" }), { status: 200 }))
        .mockImplementation(stallingFetch()),
    );
    const presence = new RadiusPresence();
    await presence.start();

    const stopped = presence.stop();
    const advanced = vi.advanceTimersByTimeAsync(RADIUS_REQUEST_TIMEOUT_MS);

    await expect(stopped).rejects.toThrow(/timed out after/);
    await advanced;
  });

  it("names the endpoint that stalled", async () => {
    vi.stubGlobal("fetch", stallingFetch());
    const presence = new RadiusPresence();

    const started = presence.start();
    const advanced = vi.advanceTimersByTimeAsync(RADIUS_REQUEST_TIMEOUT_MS);

    await expect(started).rejects.toThrow("machines/register");
    await advanced;
  });

  it("clears the deadline once a request answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<FetchStub>(async () => new Response(JSON.stringify({ id: "m1" }), { status: 200 })),
    );
    const presence = new RadiusPresence();

    const machine = await presence.start();

    expect(machine?.id).toBe("m1");
    expect(vi.getTimerCount()).toBe(1);
  });
});
