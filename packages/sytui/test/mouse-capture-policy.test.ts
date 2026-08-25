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

  it("rejects an explicit false style when the host negotiated capture", () => {
    expect(() =>
      createSytuiApp({
        source: createAppSource({
          initialState: null,
          render: () => Text({ text: "hello" }),
        }),
        styleEnvironment: { mouse: false },
        advanced: {
          environment: {
            capabilities: { mouse: true, route: "direct" },
            inputIsTTY: true,
            outputIsTTY: true,
            platform: "linux",
            rawModeAvailable: true,
            route: "direct",
            term: "xterm-256color",
          },
          input: new TestInput(),
          mouseCapture: "auto",
          output: new TestOutput(),
        },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "SYTUI_APP_INVALID_STATE",
        message: "style mouse interaction must match negotiated terminal mouse capture",
      }),
    );
  });

  it.each([
    {
      label: "tmux without evidence in auto mode",
      route: "tmux" as const,
      capabilities: {},
      mouseCapture: "auto" as const,
      expected: false,
    },
    {
      label: "SSH without evidence in capture mode",
      route: "ssh" as const,
      capabilities: {},
      mouseCapture: "capture" as const,
      expected: false,
    },
    {
      label: "tmux with matching evidence in auto mode",
      route: "tmux" as const,
      capabilities: { mouse: true, route: "tmux" as const },
      mouseCapture: "auto" as const,
      expected: true,
    },
    {
      label: "SSH with matching evidence in capture mode",
      route: "ssh" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "capture" as const,
      expected: true,
    },
    {
      label: "tmux with mismatched evidence",
      route: "tmux" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "capture" as const,
      expected: false,
    },
    {
      label: "SSH in passthrough mode",
      route: "ssh" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "passthrough" as const,
      expected: false,
    },
  ])(
    "derives public mouse style from $label",
    async ({ route, capabilities, mouseCapture, expected }) => {
      const app = createSytuiApp({
        source: createAppSource({
          initialState: null,
          render: () => Text({ text: "hello" }),
        }),
        advanced: {
          environment: {
            capabilities,
            inputIsTTY: true,
            outputIsTTY: true,
            platform: "linux",
            rawModeAvailable: true,
            route,
            term: "xterm-256color",
          },
          input: new TestInput(),
          mouseCapture,
          output: new TestOutput(),
        },
      });

      expect(app.styleEnvironment.mouse).toBe(expected);
      await app.dispose();
    },
  );
});
