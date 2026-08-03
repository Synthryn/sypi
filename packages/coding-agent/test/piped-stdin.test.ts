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
    expect(piped).toEqual({ text: "abc", truncated: true });
    expect(formatInteractivePipedStdin(piped, 3)).toContain("first 3 bytes");
  });

  it("does not read a terminal or an empty pipe", async () => {
    await expect(
      readInteractivePipedStdin(stream(new FakeStdin(["typed"], true, true))),
    ).resolves.toBeUndefined();
    await expect(readInteractivePipedStdin(stream(new FakeStdin()))).resolves.toBeUndefined();
  });

  it("returns received data when an open pipe reaches its timeout", async () => {
    const piped = await readInteractivePipedStdin(stream(new FakeStdin(["partial"], false)), {
      timeoutMs: 5,
    });
    expect(piped).toEqual({ text: "partial", truncated: true });
  });
});
