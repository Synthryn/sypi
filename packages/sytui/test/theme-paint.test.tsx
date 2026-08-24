/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, type StyleTheme } from "@sytui/core";
import type {
  StdioInputStream,
  StdioOutputStream,
  TerminalAppRenderContext,
} from "@sytui/host-node";

import {
  createApp,
  createSytuiRenderRoot,
  DEFAULT_RESOURCE_PROFILE,
  type SytuiAppOptions,
} from "../src/index.ts";
import type { AppSource } from "@sytui/jsx";

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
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

class TestOutput extends EventEmitter implements StdioOutputStream {
  readonly isTTY = true;
  columns = 20;
  rows = 4;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

const renderContext: TerminalAppRenderContext = {
  events: [],
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  },
  previousFrame: null,
  reason: "initial",
};

const redTheme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "facade-red-paint",
  tokens: { ...DEFAULT_THEME.tokens, content: "red", panel: "blue" },
};

const greenTheme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "facade-green-paint",
  tokens: { ...DEFAULT_THEME.tokens, content: "green", panel: "yellow" },
};

function source(): AppSource<null> {
  return {
    dispose: () => undefined,
    getSnapshot: () => null,
    render: () => (
      <text text="paint" style={{ paint: { background: "panel", foreground: "content" } }} />
    ),
    subscribe: () => () => undefined,
  };
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  theme: StyleTheme,
): SytuiAppOptions<null> {
  return {
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
        noColor: false,
      },
      input,
      output,
      resourceProfile: DEFAULT_RESOURCE_PROFILE,
    },
    source: source(),
    theme,
  };
}

async function encoded(theme: StyleTheme): Promise<string> {
  const input = new TestInput();
  const output = new TestOutput();
  const app = createApp(appOptions(input, output, theme));
  await app.start();
  await app.close();
  return new TextDecoder().decode(Uint8Array.from(output.bytes));
}

describe("facade theme paint output", () => {
  it("keeps the public resource profile scoped to enforced terminal output budgets", () => {
    expect(Object.keys(DEFAULT_RESOURCE_PROFILE).toSorted()).toEqual([
      "outputBytes",
      "profileId",
      "revision",
      "terminalOperations",
      "writeBoundaries",
    ]);
  });

  it("changes both the resolved frame identity and encoded terminal colors", async () => {
    const redFrame = createSytuiRenderRoot({ theme: redTheme })(
      <text text="paint" style={{ paint: { background: "panel", foreground: "content" } }} />,
      renderContext,
    ).frame;
    const greenFrame = createSytuiRenderRoot({ theme: greenTheme })(
      <text text="paint" style={{ paint: { background: "panel", foreground: "content" } }} />,
      renderContext,
    ).frame;

    expect(redFrame.styles).toContainEqual({
      attributes: [],
      background: "blue",
      foreground: "red",
      id: "1",
    });
    expect(redFrame.themeProfileHash).not.toBe(greenFrame.themeProfileHash);
    const redOutput = await encoded(redTheme);
    const greenOutput = await encoded(greenTheme);
    expect(redOutput).toContain("\u001b[0;31;44m");
    expect(greenOutput).toContain("\u001b[0;32;43m");
    expect(redOutput).not.toBe(greenOutput);
  });
});
