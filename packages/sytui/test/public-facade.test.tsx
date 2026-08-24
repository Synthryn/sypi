/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, type HitRegion, type StyleTheme } from "@sytui/core";
import { TextInputController } from "@sytui/controllers";
import { Button, Input, Text } from "@sytui/ui";

import {
  createApp,
  createAppSource,
  createSytuiApp,
  createSytuiRenderRoot,
  isSytuiError,
  runApp,
  runSytuiApp,
  staticSource,
  type SytuiApp,
  type SytuiAdvancedAppOptions,
  type SytuiAppOptions,
  type SytuiCloseReport,
  type SytuiCommandInvocation,
  type SytuiInteractionOptions,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
  type SytuiRenderOptions,
  type SytuiSignalPolicy,
  type SytuiWriteReceipt,
  type SytuiError,
  type UIChild,
  type UIComponent,
} from "../src/index.ts";
import {
  InputParser,
  type InputInteractionReceipt,
  type InputInteractionArtifactSnapshot,
  type InputMouseEvent,
  type NodeTerminalApp,
  type NodeTerminalAppFactoryOptions,
  type StdioInputStream,
  type StdioOutputStream,
  type TerminalAppRenderContext,
} from "@sytui/host-node";
import type { AppSource, RenderContext, UIActionContext, UIElement } from "@sytui/jsx";
import { completeOwnedProcessHooks } from "./process-hook-fixtures.ts";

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

function assertNoInternalFacadeFields<Fields extends never>(fields: Fields | null): Fields | null {
  expect(fields).toBeNull();
  return fields;
}

type NodeAssemblyOptionKey = Extract<
  keyof NodeTerminalAppFactoryOptions<null, UIElement>,
  | "advanced"
  | "adapter"
  | "capabilities"
  | "clock"
  | "handle"
  | "host"
  | "initialModes"
  | "parser"
  | "platformSelection"
  | "profile"
  | "probes"
  | "route"
  | "routeConfiguration"
  | "routeGeneration"
  | "session"
  | "stdio"
  | "teardown"
  | "writer"
>;

type PublicFacadeAssemblyLeak = Extract<
  keyof SytuiAppOptions<null>,
  Exclude<NodeAssemblyOptionKey, "advanced">
>;
type PublicAppAssemblyLeak = Extract<
  keyof SytuiApp<null>,
  Exclude<keyof NodeTerminalApp<null, UIElement>, "interaction">
>;

type FlatHostOptionKey =
  | "environment"
  | "input"
  | "interrupts"
  | "onRead"
  | "output"
  | "rawMode"
  | "resourceProfile"
  | "surfaceId";

type PublicFacadeFlatHostLeak = Extract<keyof SytuiAppOptions<null>, FlatHostOptionKey>;

type PublicRenderAssemblyLeak = Extract<
  keyof SytuiRenderOptions,
  "sessionGeneration" | "themeProfileHash" | "unicodeProfile"
>;

type PublicLifecycleAssemblyLeak = Extract<
  keyof SytuiWriteReceipt | keyof SytuiCloseReport,
  "session" | "writer"
>;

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

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test fixture did not provide a value");
  return value;
}

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
  columns = 70;
  isRaw = false;
  readonly rawCalls: boolean[] = [];
  rows = 20;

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
  isTTY = true;
  columns = 20;
  rows = 4;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

class DeferredOutput extends TestOutput {
  readonly writeStarted = Promise.withResolvers<void>();
  #blocked = false;

  block(): void {
    this.#blocked = true;
  }

  release(): void {
    this.#blocked = false;
    this.emit("drain");
  }

  override write(bytes: Uint8Array): boolean {
    if (!this.#blocked) return super.write(bytes);
    this.writeStarted.resolve();
    return false;
  }
}

class TestProcessHooks implements SytuiProcessHooks {
  readonly #listeners = new Map<SytuiProcessSignal, Set<() => void>>();
  readonly #failureSignal: SytuiProcessSignal | undefined;
  readonly #failure: Error;
  readonly removeAttempts: SytuiProcessSignal[] = [];
  readonly removeFailures = new Set<SytuiProcessSignal>();
  readonly throwBeforeDelete = new Set<SytuiProcessSignal>();

  constructor(failureSignal?: SytuiProcessSignal, failure = new Error("process hook failed")) {
    this.#failureSignal = failureSignal;
    this.#failure = failure;
    completeOwnedProcessHooks(this);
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
    if (this.throwBeforeDelete.has(signal)) throw new Error(`signal cleanup failed: ${signal}`);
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

const EXPECTED_OWNED_SIGNAL_CLEANUP = "SIGINT SIGTERM SIGHUP SIGQUIT SIGABRT SIGPIPE".split(" ");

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

function renderFailureSource(failed: boolean): UIElement {
  if (failed) throw new Error("source refresh failed");
  return <text>before</text>;
}

function renderConditionalInput(
  state: Readonly<{ readonly open: boolean }>,
  controller: TextInputController,
): UIElement {
  return <view>{state.open ? <Input id={501n} controller={controller} /> : null}</view>;
}

function renderModalInput(
  state: Readonly<{ readonly open: boolean }>,
  controller: TextInputController,
): UIElement {
  return (
    <view>
      <Button id={601n}>open</Button>
      {state.open ? (
        <overlay layer="modal" style={{ interaction: { focusable: false } }}>
          <Input id={602n} controller={controller} />
        </overlay>
      ) : null}
    </view>
  );
}

function renderSwitchInput(
  state: "first" | "second",
  first: TextInputController,
  second: TextInputController,
): UIElement {
  return state === "first" ? (
    <Input id={701n} controller={first} />
  ) : (
    <Input id={702n} controller={second} />
  );
}

function renderTwoInputs(
  first: TextInputController,
  second: TextInputController,
  firstId = 801n,
  secondId = 802n,
): UIElement {
  return (
    <view>
      <Input
        id={firstId}
        controller={first}
        style={{ layout: { height: { kind: "cells", value: 1 } } }}
      />
      <Input
        id={secondId}
        controller={second}
        style={{ layout: { height: { kind: "cells", value: 1 } } }}
      />
    </view>
  );
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  options: Partial<SytuiAdvancedAppOptions> = {},
): SytuiAppOptions<Readonly<{ readonly label: string }>> {
  return {
    advanced: {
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
      ...options,
    },
    source: createSource(),
  };
}

async function waitForInput(input: TestInput): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (input.listenerCount("data") === 1) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("stdio input listener did not attach");
}

async function waitForFrames(
  app: { readonly snapshot: Readonly<{ readonly framesWritten: number }> },
  expected: number,
): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (app.snapshot.framesWritten >= expected) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`expected at least ${expected} frames`);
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

function requireAggregateFailure(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected aggregate cleanup failure");
  return value;
}

function requirePublicError(value: unknown): SytuiError {
  if (!isSytuiError(value)) throw new Error("expected a bounded public error");
  return value;
}

function collectPublicErrors(value: unknown): SytuiError[] {
  if (isSytuiError(value)) return [value];
  if (!(value instanceof AggregateError)) return [];
  return value.errors.flatMap((cause) => collectPublicErrors(cause));
}

function requireHitRegion(regions: readonly HitRegion[], ownerId: bigint): HitRegion {
  const region = regions.find((candidate) => candidate.ownerId === ownerId);
  if (region === undefined) throw new Error(`missing hit region ${ownerId.toString(10)}`);
  return region;
}

function requireInteractionArtifacts(
  artifacts: InputInteractionArtifactSnapshot | null,
): InputInteractionArtifactSnapshot {
  if (artifacts === null) throw new Error("interaction artifacts missing");
  return artifacts;
}

interface BadgeProps {
  readonly label: string;
  readonly children?: UIChild;
}

const Badge: UIComponent<BadgeProps> = ({ children, label }) => (
  <view label={label}>{children}</view>
);

describe("sytui public facade", () => {
  it("accepts ordinary void command observers without exposing host callback contracts", () => {
    const calls: SytuiCommandInvocation[] = [];
    const onCommand = (invocation: SytuiCommandInvocation): void => {
      calls.push(invocation);
    };
    const onCommandAsync = (invocation: SytuiCommandInvocation): Promise<void> => {
      calls.push(invocation);
      return Promise.resolve();
    };
    const options = { onCommand, onCommandAsync } satisfies SytuiInteractionOptions;

    expect(options.onCommand).toBe(onCommand);
    expect(options.onCommandAsync).toBe(onCommandAsync);
    expect(calls).toEqual([]);
  });

  it("exposes closed custom component props through the facade", () => {
    const badge = Badge({ children: "new", label: "status" });
    // @ts-expect-error Custom component props remain closed to misspelled keys.
    const typoProps: BadgeProps = { lable: "status" };

    expect(badge.kind).toBe("view");
    expect(typoProps).toEqual({ lable: "status" });
  });

  it("creates static and stateful sources without lifecycle boilerplate", () => {
    const element = <text text="hello" />;
    const viewports: RenderContext[] = [];
    const staticAppSource = staticSource((context = { viewport: { columns: 1, rows: 1 } }) => {
      viewports.push(context);
      return element;
    });

    expect(staticAppSource.getSnapshot()).toBeNull();
    expect(staticAppSource.render(null, { viewport: { columns: 40, rows: 8 } })).toBe(element);
    expect(viewports).toEqual([{ viewport: { columns: 40, rows: 8 } }]);
    expect(staticSource(element).render(null)).toBe(element);

    const source = createAppSource({
      initialState: { count: 0 },
      render: (state) => <text text={String(state.count)} />,
    });
    let notifications = 0;
    const unsubscribe = source.subscribe(() => {
      notifications += 1;
    });

    source.setState({ count: 1 });
    source.updateState((state) => ({ count: state.count + 1 }));
    expect(source.getSnapshot()).toEqual({ count: 2 });
    expect(notifications).toBe(2);

    unsubscribe();
    source.setState({ count: 3 });
    expect(notifications).toBe(2);
    source.dispose();
    source.setState({ count: 4 });
    expect(source.getSnapshot()).toEqual({ count: 3 });
  });

  it("keeps the assembled host boundaries out of the public app type", async () => {
    assertNoInternalFacadeFields<PublicAppAssemblyLeak>(null);
    assertNoInternalFacadeFields<PublicFacadeAssemblyLeak>(null);
    assertNoInternalFacadeFields<PublicRenderAssemblyLeak>(null);
    assertNoInternalFacadeFields<PublicLifecycleAssemblyLeak>(null);
    assertNoInternalFacadeFields<Extract<"SIGTSTP", SytuiProcessSignal>>(null);
    const callerPolicy: SytuiSignalPolicy = "caller";
    expect(callerPolicy).toBe("caller");
    const app = createApp({ source: createSource() });
    expect(app).not.toHaveProperty("app");
    expect(app).not.toHaveProperty("host");
    expect(app).not.toHaveProperty("writer");
    expect(Object.getOwnPropertyNames(app).toSorted()).toEqual([
      "close",
      "dispose",
      "interaction",
      "invalidate",
      "keymap",
      "lastError",
      "run",
      "snapshot",
      "start",
      "step",
      "styleEnvironment",
      "whenIdle",
    ]);
    await app.dispose();
  });

  it("keeps host integration controls behind the advanced boundary", () => {
    assertNoInternalFacadeFields<PublicFacadeFlatHostLeak>(null);
    const semanticOptions = {
      actions: {},
      inputBindings: [],
      render: { defaultViewport: { columns: 80, rows: 24 } },
      source: createStyledSource(),
      styleEnvironment: { ascii: true },
    } satisfies SytuiAppOptions<null>;
    const advancedOptions = {
      environment: { inputIsTTY: true, outputIsTTY: true, platform: "linux" },
      input: new TestInput(),
      output: new TestOutput(),
      resourceProfile,
    } satisfies SytuiAdvancedAppOptions;
    const options = {
      ...semanticOptions,
      advanced: advancedOptions,
    } satisfies SytuiAppOptions<null>;

    expect(options.source.getSnapshot()).toBe(null);
    expect(options.advanced?.environment?.platform).toBe("linux");
  });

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

  it("derives a focused input cursor through the public render root", () => {
    const renderRoot = createSytuiRenderRoot();
    const rendered = renderRoot(
      <input id={2n} value="a界b" selectionStart={1} selectionEnd={2} />,
      {
        ...renderContext,
        interaction: { ...renderContext.interaction, focusedNodeId: 2n },
      },
    );

    expect(rendered.frame.cursor).toEqual({
      column: 3,
      row: 0,
      shape: "bar",
      visible: true,
    });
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

  it("resolves UI semantic tones through a custom public theme", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "public-facade-tone-theme",
      tokens: { ...DEFAULT_THEME.tokens, accent: "magenta" },
      branches: {
        ...DEFAULT_THEME.branches,
        dark: {
          ...DEFAULT_THEME.branches?.dark,
          tokens: { ...DEFAULT_THEME.branches?.dark?.tokens, accent: "magenta" },
        },
      },
    };
    const rendered = createSytuiRenderRoot({ theme })(
      Text({ text: "accent", tone: "accent" }),
      renderContext,
    );

    expect(rendered.frame.styles).toContainEqual(
      expect.objectContaining({ foreground: "magenta" }),
    );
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
    const options = { advanced: { resourceProfile }, source } satisfies SytuiAppOptions<
      Readonly<{ readonly label: string }>
    >;

    expect(typeof createApp).toBe("function");
    expect(options.source.getSnapshot().label).toBe("hello");
  });

  it("bridges one public action across keyboard and mouse routes with a default profile", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const calls: UIActionContext[] = [];
    const observedCommands: SytuiCommandInvocation[] = [];
    const onCommand = (invocation: SytuiCommandInvocation): void => {
      observedCommands.push(invocation);
    };
    const configuredOptions = appOptions(input, output);
    const { advanced, ...withoutProfile } = configuredOptions;
    const { resourceProfile: _resourceProfile, ...advancedWithoutProfile } = required(advanced);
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
      advanced: advancedWithoutProfile,
      actions: {
        "button.activate": (context) => {
          calls.push(context);
        },
      },
      interactionOptions: { onCommand },
      source,
    });

    await app.start();
    const pointer = {
      button: "primary" as const,
      column: 0,
      delta: 0 as const,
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
    expect(observedCommands).toHaveLength(2);
    expect(observedCommands.map((invocation) => invocation.commandId)).toEqual([
      "button.activate",
      "button.activate",
    ]);
    await app.close();
  });

  it("pins a deferred public action to its original command and handler", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: Array<Readonly<{ readonly handler: string; readonly nodeId: string }>> = [];
    const firstHandler = (context: UIActionContext): void => {
      calls.push({ handler: "first", nodeId: context.nodeId });
    };
    const secondHandler = (context: UIActionContext): void => {
      calls.push({ handler: "second", nodeId: context.nodeId });
    };
    const actions = {
      "first.activate": firstHandler,
      "second.activate": secondHandler,
    };
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      actions,
      interactionOptions: {
        onCommandAsync: async () => {
          entered.resolve();
          await release.promise;
        },
      },
      source: {
        getSnapshot: () => null,
        render: () => (
          <view>
            <Button
              id={901n}
              commandId="first.activate"
              style={{ layout: { height: { kind: "cells", value: 1 } } }}
            >
              first
            </Button>
            <Button
              id={902n}
              commandId="second.activate"
              style={{ layout: { height: { kind: "cells", value: 1 } } }}
            >
              second
            </Button>
          </view>
        ),
        subscribe: () => () => undefined,
        dispose: () => undefined,
      },
    });

    await app.start();
    const pending = app.interaction.dispatchAsync({
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    await entered.promise;
    const queued = app.interaction.dispatchBatchAsync([
      { key: "tab", modifiers: [], routeGeneration: "1", type: "key" },
    ]);
    await expect(Promise.race([queued.then(() => true), Promise.resolve(false)])).resolves.toBe(
      false,
    );
    actions["first.activate"] = secondHandler;
    release.resolve();

    await expect(pending).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(queued).resolves.toMatchObject([{ ok: true, value: { handled: true } }]);
    expect(calls).toEqual([{ handler: "first", nodeId: "901" }]);
    await app.close();
  });

  it("bridges public input controllers for focus, editing, paste, and focus boundaries", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const controller = new TextInputController({ maxLength: 2 });
    const source: AppSource<TextInputController["snapshot"]> = {
      getSnapshot: () => controller.snapshot,
      render: (state) => (
        <view>
          <Input id={101n} controller={controller} value={state.value} />
          <Button id={202n}>submit</Button>
        </view>
      ),
      subscribe: (listener) => controller.subscribe(() => listener()),
      dispose: () => undefined,
    };
    const app = createApp({
      ...appOptions(input, output),
      inputBinding: { nodeId: 101n, controller },
      source,
    });

    await app.start();
    const focus = await app.interaction.dispatchAsync({
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    expect(focus).toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.focused).toBe(true);

    const text = await app.interaction.dispatchAsync({
      routeGeneration: "1",
      text: "a",
      type: "text",
    });
    const paste = await app.interaction.dispatchAsync({
      routeGeneration: "1",
      text: "b",
      type: "paste",
    });
    expect(text).toMatchObject({ ok: true, value: { handled: true } });
    expect(paste).toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(controller.snapshot.value).toBe("ab");

    for (const key of ["left", "right", "home", "end"]) {
      await expect(
        app.interaction.dispatchAsync({
          key,
          modifiers: [],
          routeGeneration: "1",
          type: "key",
        }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    }
    await expect(
      app.interaction.dispatchAsync({
        key: "backspace",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(
      app.interaction.dispatchAsync({
        key: "delete",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.value).toBe("a");

    const moved = await app.interaction.dispatchAsync({
      key: "tab",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    expect(moved).toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    await app.invalidate();
    expect(app.interaction.snapshot.focusedNodeId).toBe(202n);
    expect(controller.snapshot.focused).toBe(false);
    const blockedText = await app.interaction.dispatchAsync({
      key: "backspace",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    const blockedPaste = await app.interaction.dispatchAsync({
      routeGeneration: "1",
      text: "z",
      type: "paste",
    });
    expect(blockedText).toMatchObject({ ok: true, value: { handled: false } });
    expect(blockedPaste).toMatchObject({ ok: true, value: { handled: false } });
    expect(controller.snapshot.value).toBe("a");
    await app.close();
  });

  it("routes multiple public controllers only to their focused numeric Input IDs", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBindings: [
        { nodeId: 301n, controller: first },
        { nodeId: 302n, controller: second },
      ],
      source: {
        getSnapshot: () => ({ first: first.snapshot, second: second.snapshot }),
        render: () => (
          <view>
            <Input
              id={301n}
              controller={first}
              style={{ layout: { height: { kind: "cells", value: 1 } } }}
            />
            <Input
              id={302n}
              controller={second}
              style={{ layout: { height: { kind: "cells", value: 1 } } }}
            />
          </view>
        ),
        subscribe: (listener) => {
          const unsubscribeFirst = first.subscribe(listener);
          const unsubscribeSecond = second.subscribe(listener);
          return () => {
            unsubscribeFirst();
            unsubscribeSecond();
          };
        },
        dispose: () => undefined,
      },
    });

    await app.start();
    expect(first.snapshot.focused).toBe(true);
    expect(second.snapshot.focused).toBe(false);
    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "a", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });

    await expect(
      app.interaction.dispatchAsync({
        key: "tab",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.invalidate();
    expect(first.snapshot.focused).toBe(false);
    expect(second.snapshot.focused).toBe(true);
    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "b", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });

    const firstRegion = requireHitRegion(
      requireInteractionArtifacts(app.interaction.artifacts).hitRegions,
      301n,
    );
    await expect(
      app.interaction.dispatchAsync({
        action: "press",
        button: "primary",
        column: firstRegion.rect.column,
        delta: 0,
        modifiers: [],
        routeGeneration: "1",
        row: firstRegion.rect.row,
        type: "mouse",
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      app.interaction.dispatchAsync({
        action: "release",
        button: "primary",
        column: firstRegion.rect.column,
        delta: 0,
        modifiers: [],
        routeGeneration: "1",
        row: firstRegion.rect.row,
        type: "mouse",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.invalidate();
    expect(first.snapshot.focused).toBe(true);
    expect(second.snapshot.focused).toBe(false);
    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "c", type: "paste" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });

    expect(first.snapshot.value).toBe("ca");
    expect(second.snapshot.value).toBe("b");
    await app.close();
  });

  it("routes Kitty associated text through the parser and public input facade", async () => {
    const controller = new TextInputController();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 901n, controller },
      source: {
        getSnapshot: () => controller.snapshot,
        render: (state) => <Input id={901n} controller={controller} value={state.value} />,
        subscribe: (listener) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    await expect(
      app.interaction.dispatchAsync({
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });

    const parser = new InputParser({ routeGeneration: "1" });
    const parseKey = (sequence: string, atMs: number): InputInteractionReceipt["event"] => {
      return required(parser.feed(sequence, { atMs })[0]);
    };

    const composed = parseKey(`${ESC}[97;1:2;101:769u`, 1);
    expect(composed).toMatchObject({
      type: "key",
      eventType: "repeat",
      text: "e\u0301",
    });
    await expect(app.interaction.dispatchAsync(composed)).resolves.toMatchObject({
      ok: true,
      value: {
        route: "text",
        handled: true,
        event: { type: "key", eventType: "repeat", text: "e\u0301" },
      },
    });

    const azerty = parseKey(`${ESC}[38:49:49;4;49u`, 2);
    expect(azerty).toMatchObject({
      type: "key",
      key: "&",
      shiftedKey: "1",
      baseLayoutKey: "1",
      text: "1",
    });
    await expect(app.interaction.dispatchAsync(azerty)).resolves.toMatchObject({
      ok: true,
      value: {
        route: "text",
        handled: true,
        event: { type: "key", key: "&", shiftedKey: "1", baseLayoutKey: "1", text: "1" },
      },
    });

    const release = parseKey(`${ESC}[97;1:3;65:33u`, 3);
    expect(release).toMatchObject({ type: "key", eventType: "release", text: "A!" });
    await expect(app.interaction.dispatchAsync(release)).resolves.toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false, event: release },
    });

    const ctrlC = required(parser.feed("\u0003", { atMs: 4 })[0]);
    expect(ctrlC).toMatchObject({ type: "key", key: "c", modifiers: ["ctrl"] });
    await expect(app.interaction.dispatchAsync(ctrlC)).resolves.toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: false, event: ctrlC },
    });

    await app.whenIdle();
    expect(controller.snapshot.value).toBe("e\u03011");
    await app.close();
  });

  it("pins async key input to the binding focused before an existing handler awaits", async () => {
    const first = new TextInputController({ value: "ab" });
    const second = new TextInputController({ value: "cd" });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBindings: [
        { nodeId: 801n, controller: first },
        { nodeId: 802n, controller: second },
      ],
      interactionOptions: {
        onKeyAsync: async () => {
          entered.resolve();
          await release.promise;
          return false;
        },
      },
      source: {
        getSnapshot: () => null,
        render: () => renderTwoInputs(first, second),
        subscribe: (listener) => {
          const unsubscribeFirst = first.subscribe(listener);
          const unsubscribeSecond = second.subscribe(listener);
          return () => {
            unsubscribeFirst();
            unsubscribeSecond();
          };
        },
        dispose: () => undefined,
      },
    });

    await app.start();
    const pending = app.interaction.dispatchAsync({
      key: "left",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    await entered.promise;
    const queued = app.interaction.dispatchAsync({
      key: "tab",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    release.resolve();

    await expect(pending).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(queued).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(first.snapshot.cursor).toBe(1);
    expect(second.snapshot.cursor).toBe(2);
    await app.close();
  });

  it("pins async text input to the binding focused before an existing handler awaits", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBindings: [
        { nodeId: 801n, controller: first },
        { nodeId: 802n, controller: second },
      ],
      interactionOptions: {
        onTextAsync: async () => {
          entered.resolve();
          await release.promise;
          return false;
        },
      },
      source: {
        getSnapshot: () => null,
        render: () => renderTwoInputs(first, second),
        subscribe: (listener) => {
          const unsubscribeFirst = first.subscribe(listener);
          const unsubscribeSecond = second.subscribe(listener);
          return () => {
            unsubscribeFirst();
            unsubscribeSecond();
          };
        },
        dispose: () => undefined,
      },
    });

    await app.start();
    const pending = app.interaction.dispatchAsync({
      routeGeneration: "1",
      text: "a",
      type: "text",
    });
    await entered.promise;
    const queued = app.interaction.dispatchAsync({
      key: "tab",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    release.resolve();

    await expect(pending).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(queued).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(first.snapshot.value).toBe("a");
    expect(second.snapshot.value).toBe("");
    await app.close();
  });

  it("pins async paste input to the binding focused before an existing handler awaits", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBindings: [
        { nodeId: 801n, controller: first },
        { nodeId: 802n, controller: second },
      ],
      interactionOptions: {
        onPasteAsync: async () => {
          entered.resolve();
          await release.promise;
          return false;
        },
      },
      source: {
        getSnapshot: () => null,
        render: () => renderTwoInputs(first, second),
        subscribe: (listener) => {
          const unsubscribeFirst = first.subscribe(listener);
          const unsubscribeSecond = second.subscribe(listener);
          return () => {
            unsubscribeFirst();
            unsubscribeSecond();
          };
        },
        dispose: () => undefined,
      },
    });

    await app.start();
    const pending = app.interaction.dispatchAsync({
      routeGeneration: "1",
      text: "p",
      type: "paste",
    });
    await entered.promise;
    const queued = app.interaction.dispatchAsync({
      key: "tab",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    release.resolve();

    await expect(pending).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(queued).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(first.snapshot.value).toBe("p");
    expect(second.snapshot.value).toBe("");
    await app.close();
  });

  it("does not mark an input focused when another focusable leads the scope", async () => {
    const controller = new TextInputController();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 401n, controller },
      source: {
        getSnapshot: () => controller.snapshot,
        render: () => (
          <view>
            <Button id={400n}>action</Button>
            <Input id={401n} controller={controller} />
          </view>
        ),
        subscribe: (listener) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(false);
    await expect(
      app.interaction.dispatchAsync({
        key: "tab",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.invalidate();
    expect(controller.snapshot.focused).toBe(true);
    await app.close();
  });

  it("routes supported editor keys and leaves unknown keys unhandled", async () => {
    const controller = new TextInputController();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 451n, controller },
      source: {
        getSnapshot: () => controller.snapshot,
        render: () => <Input id={451n} controller={controller} />,
        subscribe: (listener) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    expect(
      app.interaction.dispatch({
        key: "up",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).toMatchObject({ ok: true, value: { handled: true } });
    await expect(
      app.interaction.dispatchAsync({
        key: "c",
        modifiers: ["ctrl"],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: false } });
    await expect(
      app.interaction.dispatchAsync({
        key: "f1",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: false } });
    expect(controller.snapshot.value).toBe("");
    await app.close();
  });

  it("reconciles a conditionally mounted input binding across close and open", async () => {
    const controller = new TextInputController();
    let open = false;
    let refresh: (() => void) | undefined;
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 501n, controller },
      source: {
        getSnapshot: () => ({ open }),
        render: (state) => renderConditionalInput(state, controller),
        subscribe: (listener) => {
          refresh = listener;
          return () => {
            refresh = undefined;
          };
        },
        dispose: () => undefined,
      },
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(false);
    open = true;
    refresh?.();
    await app.invalidate();
    expect(controller.snapshot.focused).toBe(true);
    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "x", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.value).toBe("x");

    open = false;
    refresh?.();
    await app.whenIdle();
    await app.invalidate();
    expect(app.interaction.artifacts?.accessibility.nodes.map((node) => node.id)).toEqual([]);
    expect(app.interaction.snapshot.focusedNodeId).toBe(null);
    expect(controller.snapshot.focused).toBe(false);
    expect(controller.snapshot.value).toBe("x");
    await app.close();
  });

  it("reconciles bound input focus after modal publication and restores its invoker", async () => {
    const controller = new TextInputController();
    let open = false;
    let refresh: (() => void) | undefined;
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 602n, controller },
      source: {
        getSnapshot: () => ({ open }),
        render: (state) => renderModalInput(state, controller),
        subscribe: (listener) => {
          refresh = listener;
          return () => {
            refresh = undefined;
          };
        },
        dispose: () => undefined,
      },
    });

    await app.start();
    expect(app.interaction.snapshot.focusedNodeId).toBe(601n);
    expect(controller.snapshot.focused).toBe(false);

    open = true;
    refresh?.();
    await app.whenIdle();
    await app.invalidate();
    expect(app.interaction.snapshot.focusedNodeId).toBe(602n);
    expect(controller.snapshot.focused).toBe(true);

    open = false;
    refresh?.();
    await app.whenIdle();
    await app.invalidate();
    expect(app.interaction.snapshot.focusedNodeId).toBe(601n);
    expect(controller.snapshot.focused).toBe(false);
    await app.close();
  });

  it("keeps committed input metadata during a deferred repaint", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const output = new DeferredOutput();
    let active: "first" | "second" = "first";
    let refresh: (() => void) | undefined;
    const app = createApp({
      ...appOptions(new TestInput(), output),
      inputBindings: [
        { nodeId: 701n, controller: first },
        { nodeId: 702n, controller: second },
      ],
      source: {
        getSnapshot: () => active,
        render: (state) => renderSwitchInput(state, first, second),
        subscribe: (listener) => {
          refresh = listener;
          const unsubscribeFirst = first.subscribe(listener);
          const unsubscribeSecond = second.subscribe(listener);
          return () => {
            refresh = undefined;
            unsubscribeFirst();
            unsubscribeSecond();
          };
        },
        dispose: () => undefined,
      },
    });

    await app.start();
    expect(first.snapshot.focused).toBe(true);
    active = "second";
    output.block();
    refresh?.();
    const repaint = app.invalidate();
    await output.writeStarted.promise;

    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "x", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(first.snapshot.value).toBe("x");
    expect(second.snapshot.value).toBe("");
    expect(app.interaction.artifacts?.accessibility.nodes.map((node) => node.id)).toContain("701");

    output.release();
    await repaint;
    await app.whenIdle();
    expect(second.snapshot.focused).toBe(true);
    expect(first.snapshot.focused).toBe(false);
    await app.close();
  });

  it("wraps an existing async key handler without bypassing controller editing", async () => {
    const controller = new TextInputController({ value: "ab" });
    let consume = false;
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 101n, controller },
      interactionOptions: {
        onKeyAsync: () => consume,
      },
      source: {
        getSnapshot: () => controller.snapshot,
        render: () => <Input id={101n} controller={controller} />,
        subscribe: (listener) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    await expect(
      app.interaction.dispatchAsync({
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      app.interaction.dispatchAsync({
        key: "left",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.cursor).toBe(1);

    consume = true;
    await expect(
      app.interaction.dispatchAsync({
        key: "right",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.cursor).toBe(1);
    await app.close();
  });

  it("handles an over-limit paste without changing the bound input", async () => {
    const controller = new TextInputController({ maxLength: 1 });
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 101n, controller },
      source: {
        getSnapshot: () => controller.snapshot,
        render: () => <Input id={101n} controller={controller} />,
        subscribe: (listener) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    await expect(
      app.interaction.dispatchAsync({
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      app.interaction.dispatchAsync({
        routeGeneration: "1",
        text: "ab",
        type: "paste",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.value).toBe("");
    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "a", type: "paste" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.value).toBe("a");
    await app.close();
  });

  it("normalizes parser editing keys through the public input binding", async () => {
    const input = new TestInput();
    const controller = new TextInputController({ value: "ab" });
    const app = createApp({
      ...appOptions(input, new TestOutput()),
      inputBinding: { nodeId: 101n, controller },
      source: {
        getSnapshot: () => controller.snapshot,
        render: () => <Input id={101n} controller={controller} />,
        subscribe: (listener) => controller.subscribe(() => listener()),
        dispose: () => undefined,
      },
    });

    await app.start();
    const running = app.run();
    await waitForInput(input);
    input.emit(
      "data",
      Uint8Array.from([
        0x0d, 0x1b, 0x5b, 0x44, 0x08, 0x1b, 0x5b, 0x43, 0x1b, 0x5b, 0x48, 0x1b, 0x5b, 0x46, 0x1b,
        0x5b, 0x33, 0x7e,
      ]),
    );
    input.emit("data", Uint8Array.from([0x03]));
    await expect(running).resolves.toMatchObject({ outcome: "closed", signal: "interrupt" });
    expect(controller.snapshot.value).toBe("b");
    expect(app.lastError).toBeNull();
    await app.close();
  });

  it("delegates lifecycle and terminal output to the Node host", async () => {
    const input = new TestInput();
    const output = new TestOutput();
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
        output,
        resourceProfile,
      },
      source: createSource(),
    });

    const started = await app.start();
    const closed = await app.close();

    expect(started.framesWritten).toBe(1);
    expect(closed.outcome).toBe("closed");
    expect(output.bytes.length).toBeGreaterThan(0);
  });

  it("uses a public ConPTY build witness for input, resize, and restoration", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          conptyBuild: { build: 17_763, major: 10, minor: 0 },
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "win32",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      },
    });

    await app.start();
    expect(input.rawCalls).toEqual([true]);
    expect(new TextDecoder().decode(Uint8Array.from(output.bytes))).toContain("\u001b[?1049h");

    const inputStep = app.step();
    input.emit("data", Uint8Array.from([0x78]));
    await expect(inputStep).resolves.toMatchObject({
      input: { events: [{ text: "x", type: "text" }] },
      outcome: "events",
    });

    output.columns = 40;
    output.rows = 8;
    const resizeStep = app.step();
    output.emit("resize");
    await expect(resizeStep).resolves.toMatchObject({
      input: { events: [{ columns: 40, rows: 8, type: "resize" }] },
      outcome: "events",
    });
    expect(app.interaction.snapshot.viewport).toEqual({ columns: 40, rows: 8 });

    await expect(app.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
    expect(new TextDecoder().decode(Uint8Array.from(output.bytes))).toContain("\u001b[?1049l");
  });

  it("applies app style options and preserves the host NO_COLOR constraint", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          inputIsTTY: true,
          noColor: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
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
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "dumb",
        },
      },
      source,
    });

    await app.start();
    const outputText = new TextDecoder().decode(Uint8Array.from(output.bytes));

    expect(app.styleEnvironment).toEqual({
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
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          inputIsTTY: false,
          outputIsTTY: false,
          platform: "linux",
          rawModeAvailable: false,
          term: "xterm-256color",
        },
      },
      source,
    });

    await app.start();

    expect(app.styleEnvironment).toEqual({
      ascii: true,
      colorDepth: "monochrome",
      mouse: false,
      noColor: true,
    });
    await app.close();
  });

  it("rejects public style overrides that contradict host evidence", () => {
    const firstInput = new TestInput();
    const firstOutput = new TestOutput();
    expect(() =>
      createApp({
        ...appOptions(firstInput, firstOutput),
        advanced: {
          ...appOptions(firstInput, firstOutput).advanced,
          environment: {
            inputIsTTY: true,
            outputIsTTY: true,
            platform: "linux",
            rawModeAvailable: true,
            term: "dumb",
          },
        },
        source: createSource(),
        styleEnvironment: { ascii: false },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));

    const secondInput = new TestInput();
    const secondOutput = new TestOutput();
    expect(() =>
      createApp({
        ...appOptions(secondInput, secondOutput),
        advanced: {
          ...appOptions(secondInput, secondOutput).advanced,
          environment: {
            inputIsTTY: false,
            outputIsTTY: false,
            platform: "linux",
            rawModeAvailable: false,
            term: "xterm-256color",
          },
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

  it("repaints source updates while the public run waits for terminal input", async () => {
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
    const running = app.run();

    await waitForInput(input);
    await waitForFrames(app, 1);
    label = "after";
    for (const listener of listeners) listener();
    await waitForFrames(app, 2);

    expect(stripAnsiCsi(new TextDecoder().decode(Uint8Array.from(output.bytes)))).toContain(
      "after",
    );
    input.emit("data", Uint8Array.from([0x03]));
    await expect(running).resolves.toMatchObject({ outcome: "closed", signal: "interrupt" });
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("rejects a source refresh failure instead of reporting a quit", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const listeners = new Set<() => void>();
    let failed = false;
    const source: AppSource<null> = {
      getSnapshot: () => null,
      render: () => renderFailureSource(failed),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      dispose: () => undefined,
    };
    const app = createApp({ ...appOptions(input, output), source });
    const running = app.run();

    await waitForInput(input);
    await waitForFrames(app, 1);
    failed = true;
    for (const listener of listeners) listener();

    await expect(running).rejects.toMatchObject({ code: "SYTUI_APP_RENDER_FAILURE" });
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("reports source disposal failure after restoring terminal ownership", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const disposalError = new Error("source disposal failed");
    const app = createApp({
      ...appOptions(input, output),
      source: {
        getSnapshot: () => null,
        render: () => <text>dispose</text>,
        subscribe: () => () => undefined,
        dispose: () => {
          throw disposalError;
        },
      },
    });
    const running = app.run();

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    const failure = await running.then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicFailure = requirePublicError(failure);
    expect(publicFailure).not.toBe(disposalError);
    expect(publicFailure.code).toBe("SYTUI_APP_FAILURE");
    expect(publicFailure.message).toBe("unexpected application failure");
    expect(publicFailure.cause).toBeUndefined();
    expect(publicFailure.redacted).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("surfaces source cleanup from an awaited public close", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const disposalError = new Error("source close cleanup failed");
    const app = createApp({
      ...appOptions(input, output),
      source: {
        getSnapshot: () => null,
        render: () => <text>close</text>,
        subscribe: () => () => undefined,
        dispose: () => {
          throw disposalError;
        },
      },
    });

    await app.start();
    const failure = await app.close().then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicFailure = requirePublicError(failure);
    expect(publicFailure).not.toBe(disposalError);
    expect(publicFailure.code).toBe("SYTUI_APP_FAILURE");
    expect(publicFailure.message).toBe("unexpected application failure");
    expect(publicFailure.cause).toBeUndefined();
    expect(publicFailure.redacted).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("surfaces source cleanup from an awaited public dispose", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const disposalError = new Error("source dispose cleanup failed");
    const app = createApp({
      ...appOptions(input, output),
      source: {
        getSnapshot: () => null,
        render: () => <text>dispose</text>,
        subscribe: () => () => undefined,
        dispose: () => {
          throw disposalError;
        },
      },
    });

    await app.start();
    const failure = await app.dispose().then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicFailure = requirePublicError(failure);
    expect(publicFailure).not.toBe(disposalError);
    expect(publicFailure.code).toBe("SYTUI_APP_FAILURE");
    expect(publicFailure.message).toBe("unexpected application failure");
    expect(publicFailure.cause).toBeUndefined();
    expect(publicFailure.redacted).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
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
      await app.step();
    }

    expect(viewports).toEqual([
      { columns: 20, rows: 4 },
      { columns: 40, rows: 8 },
      { columns: 80, rows: 24 },
      { columns: 120, rows: 40 },
    ]);
    await app.close();
  });

  it("passes one explicit viewport to public interaction and the Node host", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createApp({
      ...appOptions(input, output),
      render: { defaultViewport: { columns: 96, rows: 28 } },
    });

    expect(app.interaction.snapshot.viewport).toEqual({ columns: 96, rows: 28 });
    await app.start();
    expect(app.interaction.snapshot.viewport).toEqual({ columns: 96, rows: 28 });
    await app.close();
  });

  it("honors explicit environment dimensions before stream dimensions", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          dimensions: { columns: 132, rows: 44 },
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      },
    });

    expect(app.interaction.snapshot.viewport).toEqual({ columns: 132, rows: 44 });
    await app.close();
  });

  it("uses input dimensions when output dimensions are invalid", async () => {
    const input = new TestInput();
    input.columns = 71;
    input.rows = 21;
    const output = new TestOutput();
    output.isTTY = false;
    output.columns = 0;
    output.rows = 0;
    const environment = {
      inputIsTTY: true,
      outputIsTTY: false,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    } as const;
    const app = createApp({
      ...appOptions(input, output),
      advanced: { ...appOptions(input, output).advanced, environment },
      render: { defaultViewport: { columns: 0, rows: 0 } },
    });

    expect(app.interaction.snapshot.viewport).toEqual({ columns: 71, rows: 21 });
    await app.dispose();
  });

  it("falls back safely when output dimension getters throw", async () => {
    const input = new TestInput();
    input.columns = 73;
    input.rows = 23;
    const output = new TestOutput();
    Object.defineProperties(output, {
      columns: {
        configurable: true,
        get: () => {
          throw new Error("columns unavailable");
        },
      },
      rows: {
        configurable: true,
        get: () => {
          throw new Error("rows unavailable");
        },
      },
    });
    const environment = {
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    } as const;
    const app = createApp({
      ...appOptions(input, output),
      advanced: { ...appOptions(input, output).advanced, environment },
    });

    expect(app.interaction.snapshot.viewport).toEqual({ columns: 73, rows: 23 });
    await app.dispose();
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
    const running = runApp(appOptions(input, output));

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("closes when Kitty Ctrl-C reports an alternate-layout key", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const running = runApp(appOptions(input, output));

    await waitForInput(input);
    input.emit("data", new TextEncoder().encode(`${ESC}[1103:1071:99;5u`));

    await expect(running).resolves.toMatchObject({ outcome: "closed", inputEvents: 1 });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("does not close when Kitty reports a Ctrl-C release", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const running = runApp(appOptions(input, output));

    await waitForInput(input);
    input.emit("data", new TextEncoder().encode(`${ESC}[99;5:3u`));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(input.rawCalls).toEqual([true]);

    input.emit("data", new TextEncoder().encode(`${ESC}[99;5u`));
    await expect(running).resolves.toMatchObject({ outcome: "closed", inputEvents: 2 });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("consumes raw Ctrl-C before interaction handlers receive it", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    let dispatched = false;
    const app = createSytuiApp({
      ...appOptions(input, output),
      interactionOptions: { onKey: () => (dispatched = true) },
    });
    const running = app.run();

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed", inputEvents: 1 });
    expect(dispatched).toBe(false);
  });

  it("preserves an input observer failure when Ctrl-C requests close", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const callbackError = new Error("input observer failed");
    const running = runSytuiApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        onRead: () => {
          throw callbackError;
        },
      },
    });

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    const failure = await running.then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicFailure = requirePublicError(failure);
    expect(publicFailure).not.toBe(callbackError);
    expect(publicFailure.code).toBe("SYTUI_APP_FAILURE");
    expect(publicFailure.message).toBe("unexpected application failure");
    expect(publicFailure.cause).toBeUndefined();
    expect(publicFailure.redacted).toBe(true);
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("owns injected process signals only while the high-level runner is active", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSytuiApp(
      appOptions(input, output, { interrupts: { jobControl: false, process: processHooks } }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGINT")).toBe(1);
    expect(processHooks.listenerCount("SIGTERM")).toBe(1);
    processHooks.emit("SIGTERM");

    await expect(running).resolves.toMatchObject({ outcome: "terminated", signal: "SIGTERM" });
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("supports an explicit caller-managed process signal policy", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSytuiApp(
      appOptions(input, output, {
        interrupts: { process: processHooks, signalPolicy: "caller" },
      }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    processHooks.emit("SIGTERM");
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("surfaces signal cleanup failure after removing every installed listener", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    processHooks.removeFailures.add("SIGINT");
    const running = runSytuiApp(
      appOptions(input, output, { interrupts: { jobControl: false, process: processHooks } }),
    );

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).rejects.toMatchObject({ name: "AggregateError" });
    expect(processHooks.removeAttempts).toEqual(EXPECTED_OWNED_SIGNAL_CLEANUP);
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("reports throw-before-delete cleanup without claiming the listener was removed", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    processHooks.throwBeforeDelete.add("SIGINT");
    const running = runSytuiApp(
      appOptions(input, output, { interrupts: { jobControl: false, process: processHooks } }),
    );

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    const failure = await running.then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(requireAggregateFailure(failure).errors).toContainEqual(
      expect.objectContaining({ message: "unexpected application failure" }),
    );
    expect(processHooks.removeAttempts).toEqual(EXPECTED_OWNED_SIGNAL_CLEANUP);
    expect(processHooks.listenerCount("SIGINT")).toBe(1);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("disposes an app when process signal setup fails before it starts", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const registrationError = Object.freeze(new Error("signal registration failed"));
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

    const failure = await runSytuiApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        interrupts: { process: processHooks },
      },
      source,
    }).then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicErrors = collectPublicErrors(failure);
    expect(publicErrors).toHaveLength(2);
    expect(publicErrors.every((error) => error.message === "unexpected application failure")).toBe(
      true,
    );
    expect(publicErrors.every((error) => error.redacted)).toBe(true);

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

  it("leaves process signal ownership with caller-managed createApp", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const app = createSytuiApp(
      appOptions(input, output, { interrupts: { process: processHooks } }),
    );

    await app.start();
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    await app.close();
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("shares concurrent close and restores terminal modes once", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSytuiApp(appOptions(input, output));
    await app.start();

    const first = app.close();
    const second = app.close();

    await Promise.all([first, second]);
    expect(input.rawCalls).toEqual([true, false]);
  });
});
