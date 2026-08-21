/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { createApp, createSytuiRenderRoot, type SytuiAppOptions } from "../src/index.ts";
import type {
  StdioInputStream,
  StdioOutputStream,
  TerminalAppRenderContext,
} from "@sytui/host-node";
import type { AppSource } from "@sytui/jsx";

const resourceProfile = {
  profileId: "facade-test",
  revision: "0.1" as const,
  memoryBytes: 1_048_576,
  stackBytes: 65_536,
  executionMicros: 100_000,
  hostCallMicros: 10_000,
  messageBytes: 1_048_576,
  sceneNodes: 256,
  sceneDepth: 32,
  pendingTasks: 8,
  eventsPerSecond: 100,
  outputBytes: 1_048_576,
  terminalOperations: 4_096,
  writeBoundaries: 4_096,
  persistentStateBytes: 0,
  restartsPerMinute: 3,
};

const renderContext: TerminalAppRenderContext = {
  events: [],
  interaction: {
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  },
  previousFrame: null,
  reason: "initial",
};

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
  readonly columns = 20;
  readonly rows = 4;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

describe("sytui public facade", () => {
  it("renders a root TSX element through the canonical JSX pipeline", () => {
    const renderRoot = createSytuiRenderRoot();
    const first = renderRoot(<text>Hello</text>, renderContext);
    const second = renderRoot(<text>Again</text>, renderContext);

    expect(first.frame.sceneRevision).toBe("1");
    expect(second.frame.sceneRevision).toBe("2");
    expect(first.artifacts.sceneRevision).toBe(first.frame.sceneRevision);
    expect(first.artifacts.sessionGeneration).toBe("1");
  });

  it("accepts the JSX AppSource shape at the public app boundary", () => {
    const source: AppSource<Readonly<{ readonly label: string }>> = {
      getSnapshot: () => ({ label: "hello" }),
      render: ({ label }) => <text>{label}</text>,
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    const options = { resourceProfile, source } satisfies SytuiAppOptions<
      Readonly<{ readonly label: string }>
    >;

    expect(typeof createApp).toBe("function");
    expect(options.source.getSnapshot().label).toBe("hello");
  });

  it("delegates lifecycle and terminal output to the Node host", async () => {
    const source: AppSource<Readonly<{ readonly label: string }>> = {
      getSnapshot: () => ({ label: "hello" }),
      render: ({ label }) => <text>{label}</text>,
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    const output = new TestOutput();
    const app = createApp({
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
      },
      input: new TestInput(),
      output,
      resourceProfile,
      source,
    });

    const started = await app.app.start();
    const closed = await app.app.close();

    expect(started.framesWritten).toBe(1);
    expect(closed.outcome).toBe("closed");
    expect(output.bytes.length).toBeGreaterThan(0);
  });
});
