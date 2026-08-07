import type {
  ExtensionAPI as PackagedExtensionAPI,
  ExtensionContext as PackagedExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import stdinExtension, {
  formatStdinMessage,
  ingestStdin,
  MAX_STDIN_BYTES,
  pipedStdinAllowed,
  readPipedStdin,
  registerStdin,
  type StdinStream,
} from "./index.js";

class FakeStdin {
  isTTY: boolean | undefined;
  readableEnded: boolean;
  private readonly chunks: Array<Buffer | string>;
  private readonly emitEnd: boolean;
  private readonly listeners = new Map<string, Array<(argument?: unknown) => void>>();
  private flushed = false;

  constructor(
    options: { chunks?: Array<Buffer | string>; isTTY?: boolean; emitEnd?: boolean } = {},
  ) {
    this.isTTY = options.isTTY;
    this.readableEnded = false;
    this.chunks = options.chunks ?? [];
    this.emitEnd = options.emitEnd ?? true;
  }

  on(event: string, listener: (argument?: unknown) => void): this {
    const current = this.listeners.get(event) ?? [];
    current.push(listener);
    this.listeners.set(event, current);
    if (event === "data" && !this.flushed) {
      this.flushed = true;
      queueMicrotask(() => this.flush());
    }
    return this;
  }

  off(event: string, listener: (argument?: unknown) => void): this {
    this.listeners.set(
      event,
      (this.listeners.get(event) ?? []).filter((candidate) => candidate !== listener),
    );
    return this;
  }

  pause(): this {
    return this;
  }

  private fire(event: string, argument?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(argument);
  }

  private flush(): void {
    for (const chunk of this.chunks) this.fire("data", chunk);
    if (!this.emitEnd) return;
    this.readableEnded = true;
    this.fire("end");
  }
}

function stream(fake: FakeStdin): StdinStream {
  return fake as unknown as StdinStream;
}

/** Harness uses source declarations while package peer resolves built declarations. */
function packagedApi(value: unknown): PackagedExtensionAPI {
  return value as PackagedExtensionAPI;
}

function packagedContext(value: unknown): PackagedExtensionContext {
  return value as PackagedExtensionContext;
}

describe("sypi-stdin", () => {
  it("reads pipe once, rejects TTY input, and caps bytes", async () => {
    await expect(
      readPipedStdin(stream(new FakeStdin({ chunks: ["one", " two"] }))),
    ).resolves.toEqual({
      text: "one two",
      truncated: false,
    });
    await expect(
      readPipedStdin(stream(new FakeStdin({ chunks: ["typed"], isTTY: true }))),
    ).resolves.toBeUndefined();
    await expect(
      readPipedStdin(stream(new FakeStdin({ chunks: ["abcdef"] })), { maxBytes: 3 }),
    ).resolves.toEqual({
      text: "abc",
      truncated: true,
      truncatedReason: "cap",
    });
  });

  it("does not report truncation for a pipe that exactly fills the cap", async () => {
    // A chunk landing exactly on the byte budget drops nothing; only a chunk
    // that overflows it — or the stream ending too late to tell — should.
    await expect(
      readPipedStdin(stream(new FakeStdin({ chunks: ["abc"] })), { maxBytes: 3 }),
    ).resolves.toEqual({ text: "abc", truncated: false });
  });

  it("times out an open stream and reports the timeout, not the byte cap", async () => {
    await expect(
      readPipedStdin(stream(new FakeStdin({ chunks: ["partial"], emitEnd: false })), {
        timeoutMs: 10,
      }),
    ).resolves.toEqual({ text: "partial", truncated: true, truncatedReason: "timeout" });
  });

  it("formats bounded input and limits ingestion to interactive mode", async () => {
    expect(
      formatStdinMessage({ text: "abc", truncated: true, truncatedReason: "cap" }, 5),
    ).toContain("first 5 bytes");
    expect(
      formatStdinMessage({ text: "abc", truncated: true, truncatedReason: "timeout" }, 5, 2_000),
    ).toContain("read timeout");
    expect(MAX_STDIN_BYTES).toBe(128 * 1024);
    expect(pipedStdinAllowed("tui")).toBe(true);
    expect(pipedStdinAllowed("rpc")).toBe(false);

    const harness = createHarness();
    expect(
      await ingestStdin(
        packagedApi(harness.pi),
        packagedContext(harness.ctx),
        stream(new FakeStdin({ chunks: ["failure"] })),
      ),
    ).toBe(true);
    expect(harness.sentMessages[0]?.content).toContain("Piped stdin:\n\nfailure");
    harness.mode = "json";
    expect(
      await ingestStdin(
        packagedApi(harness.pi),
        packagedContext(harness.ctx),
        stream(new FakeStdin({ chunks: ["ignored"] })),
      ),
    ).toBe(false);
  });

  it("runs once at session start through public sendUserMessage", async () => {
    const harness = createHarness();
    await harness.load((api) => {
      registerStdin(packagedApi(api), stream(new FakeStdin({ chunks: ["git diff"] })));
    });
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("session_start", { type: "session_start" });
    expect(harness.sentMessages).toHaveLength(1);

    const unloaded = createHarness();
    await expect(unloaded.load((api) => stdinExtension(packagedApi(api)))).resolves.toBeUndefined();
  });
});
