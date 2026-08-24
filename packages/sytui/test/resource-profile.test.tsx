/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { createApp, DEFAULT_RESOURCE_PROFILE, staticSource } from "../src/index.ts";
import type { StdioInputStream, StdioOutputStream } from "@sytui/host-node";

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(_enabled: boolean): this {
    return this;
  }
}

class TestOutput extends EventEmitter implements StdioOutputStream {
  readonly columns = 20;
  readonly isTTY = true;
  readonly rows = 4;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

describe("sytui resource profile boundary", () => {
  it("adapts the public terminal profile before host assembly", async () => {
    const app = createApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
        resourceProfile: DEFAULT_RESOURCE_PROFILE,
      },
      source: staticSource(() => <text>resource</text>),
    });

    await app.start();
    await app.close();

    expect(app.snapshot.framesWritten).toBe(1);
  });
});
