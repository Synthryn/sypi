/**
 * jardopi-stdin tests — a controllable fake pipe driven through the fake
 * `pi`/`ctx` harness. The fake stdin replays buffered chunks (and EOF) to the
 * reader's `data` listener, mimicking how a real pipe hands over its content, so
 * these assert the actual TTY guard / byte cap / timeout, not a mock of them.
 */
import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import stdinExtension, {
  formatStdinMessage,
  ingestStdin,
  MAX_STDIN_BYTES,
  pipedStdinAllowed,
  readPipedStdin,
  registerStdin,
  type StdinStream,
} from "./index.ts";

/** A scripted stdin: buffered chunks replay to the first `data` listener, then
 * EOF (unless `emitEnd:false`) or an error (`emitError`). `isTTY`/`readableEnded`
 * exercise the pre-read guards. */
class FakeStdin {
  isTTY: boolean | undefined;
  readableEnded: boolean;
  private readonly chunks: Array<Buffer | string>;
  private readonly emitEnd: boolean;
  private readonly emitError: Error | undefined;
  private readonly listeners = new Map<string, Array<(arg?: unknown) => void>>();
  private flushed = false;

  constructor(
    opts: {
      chunks?: Array<Buffer | string>;
      isTTY?: boolean;
      readableEnded?: boolean;
      emitEnd?: boolean;
      emitError?: Error;
    } = {},
  ) {
    this.isTTY = opts.isTTY;
    this.readableEnded = opts.readableEnded ?? false;
    this.chunks = opts.chunks ?? [];
    this.emitEnd = opts.emitEnd ?? true;
    this.emitError = opts.emitError;
  }

  on(event: string, listener: (arg?: unknown) => void): this {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    if (event === "data" && !this.flushed) {
      this.flushed = true;
      queueMicrotask(() => this.flush());
    }
    return this;
  }
  off(event: string, listener: (arg?: unknown) => void): this {
    const remaining = (this.listeners.get(event) ?? []).filter((l) => l !== listener);
    this.listeners.set(event, remaining);
    return this;
  }
  pause(): this {
    return this;
  }

  private fire(event: string, arg?: unknown): void {
    // `off` swaps in a new array, so this captured reference is safe to iterate
    // even when a fired listener removes itself mid-flush.
    for (const listener of this.listeners.get(event) ?? []) listener(arg);
  }
  private flush(): void {
    for (const chunk of this.chunks) this.fire("data", chunk);
    if (this.emitError !== undefined) {
      this.fire("error", this.emitError);
      return;
    }
    if (this.emitEnd) {
      this.readableEnded = true;
      this.fire("end");
    }
  }
}

/** Narrow a fake to the reader's structural surface (single test-only seam). */
function asStdin(fake: FakeStdin): StdinStream {
  return fake as unknown as StdinStream;
}

describe("readPipedStdin", () => {
  it("reads piped content to EOF", async () => {
    const piped = await readPipedStdin(
      asStdin(new FakeStdin({ chunks: ["error line 1\nerror line 2\n"] })),
    );
    expect(piped).toEqual({ text: "error line 1\nerror line 2\n", truncated: false });
  });

  it("reassembles content split across chunks", async () => {
    const piped = await readPipedStdin(asStdin(new FakeStdin({ chunks: ["foo", "bar", "baz"] })));
    expect(piped?.text).toBe("foobarbaz");
    expect(piped?.truncated).toBe(false);
  });

  it("ignores an interactive terminal (isTTY) even with content", async () => {
    const piped = await readPipedStdin(asStdin(new FakeStdin({ chunks: ["typed"], isTTY: true })));
    expect(piped).toBeUndefined();
  });

  it("ignores a stream already drained to EOF", async () => {
    const piped = await readPipedStdin(
      asStdin(new FakeStdin({ chunks: ["gone"], readableEnded: true })),
    );
    expect(piped).toBeUndefined();
  });

  it("no-ops on an empty pipe", async () => {
    const piped = await readPipedStdin(asStdin(new FakeStdin({ chunks: [] })));
    expect(piped).toBeUndefined();
  });

  it("no-ops on a whitespace-only pipe", async () => {
    const piped = await readPipedStdin(asStdin(new FakeStdin({ chunks: ["  \n\t  \n"] })));
    expect(piped).toBeUndefined();
  });

  it("caps oversized input at the byte limit and marks it truncated", async () => {
    const piped = await readPipedStdin(asStdin(new FakeStdin({ chunks: ["hello world"] })), {
      maxBytes: 5,
    });
    expect(piped).toEqual({ text: "hello", truncated: true });
  });

  it("keeps partial content when a still-open pipe times out", async () => {
    const piped = await readPipedStdin(
      asStdin(new FakeStdin({ chunks: ["streaming..."], emitEnd: false })),
      { timeoutMs: 20 },
    );
    expect(piped?.text).toBe("streaming...");
    expect(piped?.truncated).toBe(true);
  });

  it("degrades to undefined on a stream error", async () => {
    const piped = await readPipedStdin(
      asStdin(new FakeStdin({ chunks: ["partial"], emitError: new Error("broken pipe") })),
      { timeoutMs: 50 },
    );
    expect(piped).toBeUndefined();
  });
});

describe("formatStdinMessage", () => {
  it("frames untruncated content", () => {
    expect(formatStdinMessage({ text: "some output", truncated: false })).toBe(
      "Piped stdin:\n\nsome output",
    );
  });

  it("notes the cap when truncated", () => {
    const message = formatStdinMessage({ text: "abc", truncated: true }, 128 * 1024);
    expect(message).toContain("truncated to the first 128 KB");
    expect(message).toContain("abc");
  });
});

describe("pipedStdinAllowed", () => {
  it("allows only the interactive TUI; other modes let Pi own stdin", () => {
    expect(pipedStdinAllowed("tui")).toBe(true);
    expect(pipedStdinAllowed("json")).toBe(false);
    expect(pipedStdinAllowed("rpc")).toBe(false);
    expect(pipedStdinAllowed("print")).toBe(false);
  });
});

describe("ingestStdin", () => {
  it("delivers piped content as the first user turn in tui mode", async () => {
    const h = createHarness();
    const ingested = await ingestStdin(
      h.pi,
      h.ctx,
      asStdin(new FakeStdin({ chunks: ["boom: NPE at line 42\n"] })),
    );
    expect(ingested).toBe(true);
    expect(h.sentMessages).toHaveLength(1);
    const content = h.sentMessages[0]?.content;
    expect(typeof content).toBe("string");
    expect(content as string).toContain("Piped stdin:");
    expect(content as string).toContain("boom: NPE at line 42");
  });

  it("no-ops (no read, no message) when the mode owns stdin", async () => {
    const h = createHarness();
    h.mode = "json";
    const ingested = await ingestStdin(
      h.pi,
      h.ctx,
      asStdin(new FakeStdin({ chunks: ["should be ignored"] })),
    );
    expect(ingested).toBe(false);
    expect(h.sentMessages).toHaveLength(0);
  });

  it("no-ops for an interactive terminal", async () => {
    const h = createHarness();
    const ingested = await ingestStdin(
      h.pi,
      h.ctx,
      asStdin(new FakeStdin({ chunks: ["keystrokes"], isTTY: true })),
    );
    expect(ingested).toBe(false);
    expect(h.sentMessages).toHaveLength(0);
  });

  it("no-ops for an empty pipe", async () => {
    const h = createHarness();
    const ingested = await ingestStdin(h.pi, h.ctx, asStdin(new FakeStdin({ chunks: [] })));
    expect(ingested).toBe(false);
    expect(h.sentMessages).toHaveLength(0);
  });

  it("respects the caller's byte cap in the delivered message", async () => {
    const h = createHarness();
    await ingestStdin(h.pi, h.ctx, asStdin(new FakeStdin({ chunks: ["hello world"] })), {
      maxBytes: 5,
    });
    const content = h.sentMessages[0]?.content as string;
    expect(content).toContain("truncated to the first 5 bytes");
    expect(content).toContain("hello");
  });
});

describe("registerStdin wiring", () => {
  it("ingests piped stdin on session_start", async () => {
    const h = createHarness();
    await h.load((pi) =>
      registerStdin(pi, asStdin(new FakeStdin({ chunks: ["cat error.log\n"] }))),
    );
    await h.emit("session_start", { type: "session_start" });
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0]?.content as string).toContain("cat error.log");
  });

  it("stays silent on session_start for an interactive terminal", async () => {
    const h = createHarness();
    await h.load((pi) =>
      registerStdin(pi, asStdin(new FakeStdin({ chunks: ["typed"], isTTY: true }))),
    );
    await h.emit("session_start", { type: "session_start" });
    expect(h.sentMessages).toHaveLength(0);
  });

  it("default export loads without reading stdin", async () => {
    const h = createHarness();
    await expect(h.load(stdinExtension)).resolves.toBeUndefined();
  });
});

/** MAX_STDIN_BYTES stays a bounded, sensible default. */
describe("MAX_STDIN_BYTES", () => {
  it("is a bounded default (<=256 KB)", () => {
    expect(MAX_STDIN_BYTES).toBeGreaterThan(0);
    expect(MAX_STDIN_BYTES).toBeLessThanOrEqual(256 * 1024);
  });
});
