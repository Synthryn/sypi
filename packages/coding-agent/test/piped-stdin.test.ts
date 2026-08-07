import { describe, expect, it } from "vitest";
import {
  formatInteractivePipedStdin,
  readInteractivePipedStdin,
  type PipedStdinStream,
} from "../src/cli/piped-stdin.ts";

class FakeStdin {
  isTTY: boolean | undefined;
  readableEnded = false;
  private readonly listeners = new Map<string, Array<(value?: unknown) => void>>();
  private readonly chunks: Array<Buffer | string>;
  private readonly end: boolean;

  constructor(chunks: Array<Buffer | string> = [], end = true, isTTY?: boolean) {
    this.chunks = chunks;
    this.end = end;
    this.isTTY = isTTY;
  }

  on(event: string, listener: (value?: unknown) => void): this {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
    if (event === "data") queueMicrotask(() => this.flush());
    return this;
  }
  off(event: string, listener: (value?: unknown) => void): this {
    this.listeners.set(
      event,
      (this.listeners.get(event) ?? []).filter((item) => item !== listener),
    );
    return this;
  }
  pause(): this {
    return this;
  }
  private fire(event: string, value?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(value);
  }
  private flush(): void {
    for (const chunk of this.chunks) this.fire("data", chunk);
    if (this.end) {
      this.readableEnded = true;
      this.fire("end");
    }
  }
}

function stream(stdin: FakeStdin): PipedStdinStream {
  return stdin as unknown as PipedStdinStream;
}

describe("interactive piped stdin", () => {
  it("keeps the default extension's framed first turn", async () => {
    const piped = await readInteractivePipedStdin(stream(new FakeStdin(["error at line 3\n"])));
    if (piped === undefined) {
      throw new Error("expected piped input");
    }
    expect(piped).toEqual({ text: "error at line 3\n", truncated: false });
    expect(formatInteractivePipedStdin(piped)).toBe("Piped stdin:\n\nerror at line 3\n");
  });

  it("caps a pipe and notes the cap", async () => {
    const piped = await readInteractivePipedStdin(stream(new FakeStdin(["abcdef"])), {
      maxBytes: 3,
    });
    if (piped === undefined) {
      throw new Error("expected piped input");
    }
    expect(piped).toEqual({ text: "abc", truncated: true, truncatedReason: "cap" });
    expect(formatInteractivePipedStdin(piped, 3)).toContain("first 3 bytes");
  });

  it("does not report truncation for a pipe that exactly fills the cap", async () => {
    // A chunk landing exactly on the byte budget drops nothing; only a chunk
    // that overflows it — or the stream ending too late to tell — should.
    const piped = await readInteractivePipedStdin(stream(new FakeStdin(["abc"])), {
      maxBytes: 3,
    });
    if (piped === undefined) {
      throw new Error("expected piped input");
    }
    expect(piped).toEqual({ text: "abc", truncated: false });
    expect(formatInteractivePipedStdin(piped, 3)).not.toContain("truncated");
  });

  it("does not read a terminal or an empty pipe", async () => {
    await expect(
      readInteractivePipedStdin(stream(new FakeStdin(["typed"], true, true))),
    ).resolves.toBeUndefined();
    await expect(readInteractivePipedStdin(stream(new FakeStdin()))).resolves.toBeUndefined();
  });

  it("reports a timeout cutoff as a timeout, not a lie about the byte cap", async () => {
    const piped = await readInteractivePipedStdin(stream(new FakeStdin(["partial"], false)), {
      timeoutMs: 5,
    });
    expect(piped).toEqual({ text: "partial", truncated: true, truncatedReason: "timeout" });
    if (piped === undefined) {
      throw new Error("expected piped input");
    }
    const message = formatInteractivePipedStdin(piped);
    expect(message).toContain("read timeout");
    expect(message).not.toContain("128 KB");
  });
});
