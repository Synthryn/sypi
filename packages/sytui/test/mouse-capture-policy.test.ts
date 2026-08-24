import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { Text } from "@sytui/ui";
import {
  createAppSource,
  createSytuiApp,
  type SytuiInputStream,
  type SytuiOutputStream,
} from "../src/index.ts";

class TestInput extends EventEmitter implements SytuiInputStream {
  readonly isTTY = true;
  readonly columns = 80;
  readonly rows = 24;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly isTTY = true;
  readonly columns = 80;
  readonly rows = 24;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

describe("SyTUI public mouse capture policy", () => {
  it("keeps render mouse capability separate from no-color styling", async () => {
    const app = createSytuiApp({
      source: createAppSource({
        initialState: null,
        render: () => Text({ text: "hello" }),
      }),
      advanced: {
        environment: {
          inputIsTTY: true,
          noColor: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        mouseCapture: "passthrough",
        output: new TestOutput(),
      },
    });

    expect(app.styleEnvironment).toMatchObject({
      mouse: false,
      noColor: true,
      colorDepth: "monochrome",
    });
    await expect(app.dispose()).resolves.toMatchObject({ outcome: "closed" });
  });
});
