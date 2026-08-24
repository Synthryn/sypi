/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import {
  createApp,
  createAppSource,
  type StdioInputOwnership,
  type SytuiInputStream,
  type SytuiOutputStream,
} from "../src/index.ts";

class BorrowedInput extends EventEmitter implements SytuiInputStream {
  readonly columns = 80;
  readonly isTTY = true;
  isRaw = false;
  paused = false;
  pauseCalls = 0;
  resumeCalls = 0;
  readonly rows = 24;
  readonly rawCalls: boolean[] = [];

  isPaused(): boolean {
    return this.paused;
  }

  pause(): this {
    this.pauseCalls += 1;
    this.paused = true;
    return this;
  }

  resume(): this {
    this.resumeCalls += 1;
    this.paused = false;
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 24;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

describe("public stdin ownership", () => {
  it("preserves caller-owned flow through createApp", async () => {
    const input = new BorrowedInput();
    const output = new TestOutput();
    const inputOwnership: StdioInputOwnership = "borrowed";
    const app = createApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        inputOwnership,
        output,
      },
      source: createAppSource({
        initialState: null,
        render: () => <text text="borrowed" />,
      }),
    });

    await app.start();
    await app.close();

    expect(input.resumeCalls).toBe(0);
    expect(input.pauseCalls).toBe(0);
    expect(input.paused).toBe(false);
    expect(input.rawCalls).toEqual([true, false]);
  });
});
