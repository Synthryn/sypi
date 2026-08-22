/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME, type StyleTheme } from "@sytui/core";

import {
  createApp,
  createSytuiApp,
  createSytuiRenderRoot,
  runSytuiApp,
  type SytuiAppOptions,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
} from "../src/index.ts";
import type {
  InputInteractionReceipt,
  InputMouseEvent,
  StdioInputStream,
  StdioOutputStream,
  TerminalAppRenderContext,
} from "@sytui/host-node";
import type { AppSource, RenderContext, UIActionContext } from "@sytui/jsx";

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
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  },
  previousFrame: null,
  reason: "initial",
};

const ESC = "\u001b";
const ANSI_CSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "gu");

function stripAnsiCsi(value: string): string {
  return value.replace(ANSI_CSI, "");
}

function pointerReceipt(
  action: InputMouseEvent["action"],
  targetId: bigint,
): InputInteractionReceipt {
  const event: InputMouseEvent = {
    action,
    button: action === "wheel" || action === "move" ? "none" : "primary",
    column: 1,
    delta: action === "wheel" ? 1 : 0,
    modifiers: [],
    routeGeneration: "0",
    row: 1,
    type: "mouse",
  };
  return Object.freeze({
    command: null,
    event,
    handled: false,
    keyboard: null,
    pointer: null,
    route: "pointer",
    targetId,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  });
}

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
  isRaw = false;
  readonly rawCalls: boolean[] = [];

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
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

class TestProcessHooks implements SytuiProcessHooks {
  readonly #listeners = new Map<SytuiProcessSignal, Set<() => void>>();
  readonly #failureSignal: SytuiProcessSignal | undefined;
  readonly #failure: Error;
  readonly removeAttempts: SytuiProcessSignal[] = [];
  readonly removeFailures = new Set<SytuiProcessSignal>();

  constructor(failureSignal?: SytuiProcessSignal, failure = new Error("process hook failed")) {
    this.#failureSignal = failureSignal;
    this.#failure = failure;
  }

  on(signal: SytuiProcessSignal, listener: () => void): this {
    if (signal === this.#failureSignal) throw this.#failure;
    const listeners = this.#listeners.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(signal, listeners);
    return this;
  }

  removeListener(signal: SytuiProcessSignal, listener: () => void): this {
    this.removeAttempts.push(signal);
    this.#listeners.get(signal)?.delete(listener);
    if (this.removeFailures.has(signal)) throw new Error(`signal cleanup failed: ${signal}`);
    return this;
  }

  emit(signal: SytuiProcessSignal): void {
    for (const listener of this.#listeners.get(signal) ?? []) listener();
  }

  listenerCount(signal: SytuiProcessSignal): number {
    return this.#listeners.get(signal)?.size ?? 0;
  }
}

function createSource(): AppSource<Readonly<{ readonly label: string }>> {
  return {
    getSnapshot: () => ({ label: "hello" }),
    render: ({ label }) => <text>{label}</text>,
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function createStyledSource(): AppSource<null> {
  return {
    getSnapshot: () => null,
    render: () => (
      <text
        text="styled"
        style={{ paint: { background: "black", emphasis: ["bold"], foreground: "cyan" } }}
      />
    ),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function createGlyphSource(text: string): AppSource<null> {
  return {
    getSnapshot: () => null,
    render: () => <text text={text} glyph="horizontal" />,
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  options: Pick<SytuiAppOptions<Readonly<{ readonly label: string }>>, "interrupts"> = {},
): SytuiAppOptions<Readonly<{ readonly label: string }>> {
  return {
    environment: {
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    },
    input,
    output,
    resourceProfile,
    source: createSource(),
    ...options,
  };
}

async function waitForInput(input: TestInput): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (input.listenerCount("data") === 1) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("stdio input listener did not attach");
}

function requireArtifacts<T extends { readonly artifacts?: unknown }>(
  result: T,
): NonNullable<T["artifacts"]> {
  if (result.artifacts === undefined || result.artifacts === null)
    throw new Error("render artifacts missing");
  return result.artifacts;
}

function requireRenderContext(context: RenderContext | undefined): RenderContext {
  if (context === undefined) throw new Error("source render context missing");
  return context;
}

describe("sytui public facade", () => {
  it("renders a root TSX element through the canonical JSX pipeline", () => {
    const renderRoot = createSytuiRenderRoot();
    const first = renderRoot(<text>Hello</text>, renderContext);
    const second = renderRoot(<text>Again</text>, renderContext);
    const firstArtifacts = requireArtifacts(first);

    expect(first.frame.sceneRevision).toBe("1");
    expect(second.frame.sceneRevision).toBe("2");
    expect(firstArtifacts.sceneRevision).toBe(first.frame.sceneRevision);
    expect(firstArtifacts.sessionGeneration).toBe("1");
  });

  it("forwards the typed style environment through the public render root", () => {
    const renderRoot = createSytuiRenderRoot({
      styleEnvironment: { ascii: true, noColor: true },
    });
    const rendered = renderRoot(
      <text text="styled" style={{ paint: { background: "surface", foreground: "cyan" } }} />,
      renderContext,
    );
    const artifacts = requireArtifacts(rendered);

    expect(rendered.frame.styles).toContainEqual({
      attributes: [],
      background: "default",
      foreground: "default",
      id: "1",
    });
    expect(artifacts.sceneRevision).toBe(rendered.frame.sceneRevision);
  });

  it("forwards a custom semantic glyph registry through the public renderer", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        horizontal: { ascii: "=", unicode: "╸" },
      },
      id: "public-facade-glyphs",
    };
    const renderRoot = createSytuiRenderRoot({
      styleEnvironment: { ascii: true },
      theme,
    });

    const rendered = renderRoot(<text text="╸╸" glyph="horizontal" />, renderContext);

    expect(rendered.frame.spans.map((span) => span.text).join("")).toBe("==");
  });

  it("resolves custom selection glyphs in Unicode and ASCII profiles", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        selection: { ascii: "=", unicode: "◆" },
      },
      id: "public-facade-selection-glyphs",
    };
    const unicode = createSytuiRenderRoot({ theme, styleEnvironment: { ascii: false } })(
      <text text="▸" glyph="selection" />,
      renderContext,
    );
    const ascii = createSytuiRenderRoot({ theme, styleEnvironment: { ascii: true } })(
      <text text="▸" glyph="selection" />,
      renderContext,
    );

    expect(unicode.frame.spans.map((span) => span.text).join("")).toContain("◆");
    expect(unicode.frame.spans.map((span) => span.text).join("")).not.toContain("▸");
    expect(ascii.frame.spans.map((span) => span.text).join("")).toContain("=");
    expect(ascii.frame.spans.map((span) => span.text).join("")).not.toContain("▸");
  });

  it("carries custom glyphs through createApp and fails closed on invalid mappings", async () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        horizontal: { ascii: "=", unicode: "╸" },
      },
      id: "public-facade-app-glyphs",
    };
    const input = new TestInput();
    const output = new TestOutput();
    const app = createApp({
      ...appOptions(input, output),
      source: createGlyphSource("╸╸"),
      styleEnvironment: { ascii: true },
      theme,
    });

    await app.start();
    const outputText = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(stripAnsiCsi(outputText)).toContain("==");
    await app.close();

    const invalidTheme: StyleTheme = {
      ...theme,
      glyphs: {
        ...theme.glyphs,
        horizontal: { ascii: "=", unicode: "\u001b" },
      },
    };
    const invalidApp = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      source: createGlyphSource("╸"),
      theme: invalidTheme,
    });

    await expect(invalidApp.start()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
    });
  });

  it("uses committed focus instead of pointer targets when rendering artifacts", () => {
    const renderRoot = createSytuiRenderRoot();
    const root = (
      <view>
        <input
          id={2n}
          semantics={{ name: "First input", role: "textbox" }}
          style={{ interaction: { focusable: true } }}
          value="Focused"
        />
        <input
          id={7n}
          semantics={{ name: "Second input", role: "textbox" }}
          style={{ interaction: { focusable: true } }}
          value="Clicked"
        />
      </view>
    );
    const focusedContext: TerminalAppRenderContext = {
      ...renderContext,
      interaction: { ...renderContext.interaction, focusedNodeId: 2n },
    };

    const focused = renderRoot(root, focusedContext);
    const moved = renderRoot(root, {
      ...focusedContext,
      events: [pointerReceipt("move", 99n)],
    });
    const wheeled = renderRoot(root, {
      ...focusedContext,
      events: [pointerReceipt("wheel", 99n)],
    });
    const clicked = renderRoot(root, {
      ...focusedContext,
      events: [pointerReceipt("press", 7n)],
      interaction: { ...focusedContext.interaction, focusedNodeId: 7n },
    });
    const focusedArtifacts = requireArtifacts(focused);
    const movedArtifacts = requireArtifacts(moved);
    const wheeledArtifacts = requireArtifacts(wheeled);
    const clickedArtifacts = requireArtifacts(clicked);

    expect(focusedArtifacts.accessibility.focusedNodeId).toBe("2");
    expect(movedArtifacts.accessibility.focusedNodeId).toBe("2");
    expect(wheeledArtifacts.accessibility.focusedNodeId).toBe("2");
    expect(clickedArtifacts.accessibility.focusedNodeId).toBe("7");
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

  it("bridges one public action across keyboard and mouse routes with a default profile", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const calls: UIActionContext[] = [];
    const { resourceProfile: _resourceProfile, ...withoutProfile } = appOptions(input, output);
    const source: AppSource<null> = {
      getSnapshot: () => null,
      render: () => (
        <view
          id={2n}
          semantics={{ name: "run", role: "button" }}
          style={{
            interaction: { focusable: true },
            layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 8 } },
          }}
          bindings={[
            {
              commandId: "button.activate",
              keyboardRoutes: [{ keys: ["Enter"] }],
              pointerRoutes: [{ button: "primary", gesture: "activate" }],
            },
          ]}
        >
          <text>run</text>
        </view>
      ),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    const app = createApp({
      ...withoutProfile,
      actions: { "button.activate": (context) => calls.push(context) },
      source,
    });

    await app.start();
    const pointer = {
      button: "primary" as const,
      column: 0,
      delta: 0,
      modifiers: [],
      routeGeneration: "1",
      row: 0,
      type: "mouse" as const,
    };
    await app.interaction.dispatchAsync({ ...pointer, action: "press" });
    await app.interaction.dispatchAsync({ ...pointer, action: "release" });
    await app.interaction.dispatchAsync({
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });

    expect(calls.map((context) => context.inputRoute)).toEqual(["pointer", "keyboard"]);
    expect(calls).toEqual([
      expect.objectContaining({ commandId: "button.activate", nodeId: "2" }),
      expect.objectContaining({ commandId: "button.activate", nodeId: "2" }),
    ]);
    await app.close();
  });

  it("delegates lifecycle and terminal output to the Node host", async () => {
    const output = new TestOutput();
    const app = createApp({
      ...appOptions(new TestInput(), output),
    });

    const started = await app.start();
    const closed = await app.close();

    expect(started.framesWritten).toBe(1);
    expect(closed.outcome).toBe("closed");
    expect(output.bytes.length).toBeGreaterThan(0);
  });

  it("applies app style options and preserves the host NO_COLOR constraint", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createApp({
      ...appOptions(input, output),
      environment: {
        inputIsTTY: true,
        noColor: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      source: createStyledSource(),
      styleEnvironment: { colorScheme: "light" },
    });

    await app.start();
    const outputText = new TextDecoder().decode(Uint8Array.from(output.bytes));

    expect(outputText).toContain("\u001b[0;1m");
    expect(outputText).not.toContain("\u001b[0;1;36;40m");
    await app.close();
  });

  it("uses one host-derived TERM=dumb environment for source and public rendering", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const source: AppSource<null> = {
      getSnapshot: () => null,
      render: () => (
        <text text="dumb" style={{ paint: { background: "black", foreground: "cyan" } }} />
      ),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    const app = createApp({
      ...appOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "dumb",
      },
      source,
    });

    await app.start();
    const outputText = new TextDecoder().decode(Uint8Array.from(output.bytes));

    expect(app.app.styleEnvironment).toEqual({
      ascii: true,
      colorDepth: "monochrome",
      mouse: false,
      noColor: true,
    });
    expect(outputText).not.toContain("\u001b[0;36;40m");
    await app.close();
  });

  it("uses a conservative no-color environment when the public path is non-TTY", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const source: AppSource<null> = {
      getSnapshot: () => null,
      render: () => <text text="plain" style={{ paint: { foreground: "cyan" } }} />,
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    const app = createApp({
      ...appOptions(input, output),
      environment: {
        inputIsTTY: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: false,
        term: "xterm-256color",
      },
      source,
    });

    await app.start();

    expect(app.app.styleEnvironment).toEqual({
      ascii: true,
      colorDepth: "monochrome",
      mouse: false,
      noColor: true,
    });
    await app.close();
  });

  it("rejects public style overrides that contradict host evidence", () => {
    expect(() =>
      createApp({
        ...appOptions(new TestInput(), new TestOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "dumb",
        },
        source: createSource(),
        styleEnvironment: { ascii: false },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));

    expect(() =>
      createApp({
        ...appOptions(new TestInput(), new TestOutput()),
        environment: {
          inputIsTTY: false,
          outputIsTTY: false,
          platform: "linux",
          rawModeAvailable: false,
          term: "xterm-256color",
        },
        source: createSource(),
        styleEnvironment: { mouse: true },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it("repaints source updates through the canonical renderer", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const listeners = new Set<() => void>();
    let label = "before";
    const source: AppSource<Readonly<{ readonly label: string }>> = {
      getSnapshot: () => ({ label }),
      render: (state) => <text>{state.label}</text>,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      dispose: () => undefined,
    };
    const app = createApp({ ...appOptions(input, output), source });

    await app.start();
    label = "after";
    for (const listener of listeners) listener();
    await app.whenIdle();

    expect(app.snapshot).toMatchObject({ framesWritten: 2, state: "active" });
    await app.close();
  });

  it("passes the live terminal viewport to source renders", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const viewports: Array<Readonly<{ readonly columns: number; readonly rows: number }>> = [];
    const source: AppSource<Readonly<{ readonly label: string }>> = {
      getSnapshot: () => ({ label: "viewport" }),
      render: (_state, context) => {
        viewports.push(requireRenderContext(context).viewport);
        return <text>viewport</text>;
      },
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    const app = createApp({ ...appOptions(input, output), source });

    await app.start();
    for (const viewport of [
      { columns: 40, rows: 8 },
      { columns: 80, rows: 24 },
      { columns: 120, rows: 40 },
    ]) {
      output.columns = viewport.columns;
      output.rows = viewport.rows;
      output.emit("resize");
      await app.app.app.step();
    }

    expect(viewports).toEqual([
      { columns: 20, rows: 4 },
      { columns: 40, rows: 8 },
      { columns: 80, rows: 24 },
      { columns: 120, rows: 40 },
    ]);
    await app.close();
  });

  it("disposes a started app by restoring terminal ownership", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createApp(appOptions(input, output));

    await app.start();
    expect(input.listenerCount("data")).toBe(1);
    expect(input.listenerCount("end")).toBe(1);
    expect(output.listenerCount("resize")).toBe(1);

    const first = app.dispose();
    const second = app.dispose();
    const [firstReport, secondReport] = await Promise.all([first, second]);
    expect(firstReport.outcome).toBe("closed");
    expect(secondReport.outcome).toBe("closed");
    expect(input.isRaw).toBe(false);
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("end")).toBe(0);
    expect(input.listenerCount("error")).toBe(0);
    expect(input.listenerCount("close")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);

    const outputText = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(outputText).toContain("\u001b[?2004l");
    expect(outputText).toContain("\u001b[?1049l");
  });

  it("closes normally when raw Ctrl-C arrives on the input stream", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const running = runSytuiApp(appOptions(input, output));

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("consumes raw Ctrl-C before interaction handlers receive it", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSytuiApp(appOptions(input, output));
    const dispatch = vi.spyOn(app.interaction, "dispatchBatchAsync");
    const running = app.app.run();

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed", inputEvents: 1 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("preserves an input observer failure when Ctrl-C requests close", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const callbackError = new Error("input observer failed");
    const running = runSytuiApp({
      ...appOptions(input, output),
      onRead: () => {
        throw callbackError;
      },
    });

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).rejects.toBe(callbackError);
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("owns injected process signals only while the high-level runner is active", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSytuiApp(
      appOptions(input, output, { interrupts: { process: processHooks } }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGINT")).toBe(1);
    expect(processHooks.listenerCount("SIGTERM")).toBe(1);
    processHooks.emit("SIGTERM");

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("continues signal cleanup after a remover failure without masking the run result", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    processHooks.removeFailures.add("SIGINT");
    const running = runSytuiApp(
      appOptions(input, output, { interrupts: { process: processHooks } }),
    );

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(processHooks.removeAttempts).toEqual(["SIGINT", "SIGTERM"]);
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("disposes an app when process signal setup fails before it starts", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const registrationError = new Error("signal registration failed");
    const processHooks = new TestProcessHooks("SIGTERM", registrationError);
    processHooks.removeFailures.add("SIGINT");
    let unsubscribeCalls = 0;
    let disposeCalls = 0;
    const source: AppSource<null> = {
      getSnapshot: () => null,
      render: () => <text>setup failure</text>,
      subscribe: () => () => {
        unsubscribeCalls += 1;
      },
      dispose: () => {
        disposeCalls += 1;
      },
    };

    await expect(
      runSytuiApp({
        ...appOptions(input, output),
        interrupts: { process: processHooks },
        source,
      }),
    ).rejects.toBe(registrationError);

    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    expect(processHooks.removeAttempts).toEqual(["SIGINT"]);
    expect(unsubscribeCalls).toBe(1);
    expect(disposeCalls).toBe(1);
    expect(input.rawCalls).toEqual([]);
  });

  it("does not install process handlers when interrupt handling is opted out", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSytuiApp(
      appOptions(input, output, { interrupts: { enabled: false, process: processHooks } }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    processHooks.emit("SIGINT");
    input.emit("end");

    await expect(running).resolves.toMatchObject({ outcome: "eof" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("shares concurrent close and restores terminal modes once", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSytuiApp(appOptions(input, output));
    await app.app.start();

    const first = app.app.close();
    const second = app.app.close();

    await Promise.all([first, second]);
    expect(input.rawCalls).toEqual([true, false]);
  });
});
