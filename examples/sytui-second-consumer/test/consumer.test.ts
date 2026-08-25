import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import {
  type SytuiAppOptions,
  createApp,
  type AppSource,
  type RenderContext,
  type SytuiProcessFailureEvent,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
  type UIActionContext,
} from "sytui";
import { Button, createActionBinding, Input, Stack, Text, TextInputController } from "sytui/ui";

import {
  createPublicDashboardConsumer,
  createPublicDashboardTerminalApp,
  runPublicDashboardApp,
  type PublicCommandInvocation,
} from "../src/index.ts";

type SytuiAdvancedAppOptions = NonNullable<SytuiAppOptions<unknown>["advanced"]>;
type SytuiInputStream = NonNullable<SytuiAdvancedAppOptions["input"]>;
type SytuiOutputStream = NonNullable<SytuiAdvancedAppOptions["output"]>;
type InputListener = (...arguments_: unknown[]) => void;

class TestInput implements SytuiInputStream {
  readonly isTTY = true;
  isRaw = false;
  readonly rawCalls: boolean[] = [];
  readonly #listeners = new Map<string, Set<InputListener>>();

  on(event: string, listener: InputListener): this {
    const listeners = this.#listeners.get(event) ?? new Set<InputListener>();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
    return this;
  }

  removeListener(event: string, listener: InputListener): this {
    this.#listeners.get(event)?.delete(listener);
    return this;
  }

  hasDataListener(): boolean {
    return (this.#listeners.get("data")?.size ?? 0) > 0;
  }

  emitData(data: Uint8Array): void {
    for (const listener of this.#listeners.get("data") ?? []) listener(data);
  }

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

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly isTTY = true;
  columns = 100;
  rows = 40;
  readonly bytes: number[] = [];
  readonly writes: Uint8Array[] = [];

  setViewport(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
  }

  write(bytes: Uint8Array): boolean {
    const write = Uint8Array.from(bytes);
    this.writes.push(write);
    this.bytes.push(...write);
    return true;
  }
}

class TestProcessHooks implements SytuiProcessHooks {
  readonly #listeners = new Map<SytuiProcessSignal, Set<() => void>>();
  readonly removeAttempts: SytuiProcessSignal[] = [];
  readonly removeFailures = new Set<SytuiProcessSignal>();

  on(signal: SytuiProcessSignal, listener: () => void): this {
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

  raise(_signal: SytuiProcessSignal): void {
    return;
  }

  onFailure(_event: SytuiProcessFailureEvent, _listener: (cause: unknown) => void): this {
    return this;
  }

  removeFailureListener(
    _event: SytuiProcessFailureEvent,
    _listener: (cause: unknown) => void,
  ): this {
    return this;
  }

  rethrow(cause: unknown): never {
    throw cause;
  }
}

const resourceProfile = {
  profileId: "second-consumer-test",
  revision: "0.1" as const,
  memoryBytes: 1_048_576,
  stackBytes: 65_536,
  executionMicros: 100_000,
  hostCallMicros: 10_000,
  messageBytes: 1_048_576,
  sceneNodes: 512,
  sceneDepth: 64,
  pendingTasks: 16,
  eventsPerSecond: 100,
  outputBytes: 1_048_576,
  terminalOperations: 4_096,
  writeBoundaries: 4_096,
  persistentStateBytes: 0,
  restartsPerMinute: 3,
};

function requireSuccess<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (!result.ok || result.value === undefined) throw new Error("expected a successful result");
  return result.value;
}

function requireDefined<Value>(value: Value | null | undefined): Value {
  if (value === null || value === undefined) throw new Error("expected a defined value");
  return value;
}

function commandInvocation(
  commandId: string,
  targetId: bigint,
  inputRoute: PublicCommandInvocation["inputRoute"],
): PublicCommandInvocation {
  return { commandId, inputRoute, targetId };
}

async function waitForInput(input: TestInput): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (input.hasDataListener()) return;
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  }
  throw new Error("stdio input listener did not attach");
}

async function waitForCondition(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (condition()) return;
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  }
  throw new Error("condition did not become true");
}

function targetRegion<Value extends { readonly targetId: bigint; readonly ownerId: bigint }>(
  regions: readonly Value[],
  targetId: bigint,
): Value | undefined {
  return regions.find((region) => region.targetId === targetId || region.ownerId === targetId);
}

interface AccessibleNodeSummary {
  readonly id: string;
  readonly name: string;
  readonly role: string;
}

interface AccessibleArtifactSummary {
  readonly accessibility: { readonly nodes: readonly AccessibleNodeSummary[] };
}

function accessibleNodeId(
  artifacts: AccessibleArtifactSummary,
  role: string,
  name: string,
): bigint | undefined {
  const node = artifacts.accessibility.nodes.find(
    (candidate) => candidate.role === role && candidate.name === name,
  );
  return node === undefined ? undefined : BigInt(node.id);
}

function targetRegionByAccessibility<
  Value extends { readonly targetId: bigint; readonly ownerId: bigint },
>(
  artifacts: AccessibleArtifactSummary & { readonly hitRegions: readonly Value[] },
  role: string,
  name: string,
): Value | undefined {
  const nodeId = accessibleNodeId(artifacts, role, name);
  return nodeId === undefined ? undefined : targetRegion(artifacts.hitRegions, nodeId);
}

function visibleOutput(bytes: readonly number[]): string {
  const ansi = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;?]*[ -/]*[@-~]`, "gu");
  return new TextDecoder().decode(Uint8Array.from(bytes)).replace(ansi, "");
}

function latestVisibleOutput(output: TestOutput): string {
  const latest = output.writes.at(-1);
  return visibleOutput(latest === undefined ? [] : [...latest]);
}

function selectionMarkerFor(label: string, marker: string): RegExp {
  return new RegExp(`${marker}\\s*${label}`, "u");
}

function isAscii(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || codePoint > 0x7f) return false;
  }
  return true;
}

function visibleFocusableIds(
  targets: readonly {
    readonly focusable: boolean;
    readonly nodeId: bigint;
    readonly visible: boolean;
  }[],
): ReadonlySet<bigint> {
  return new Set(
    targets.filter((target) => target.visible && target.focusable).map((target) => target.nodeId),
  );
}

function visibleTargetIds(
  targets: readonly {
    readonly nodeId: bigint;
    readonly visible: boolean;
  }[],
): ReadonlySet<bigint> {
  return new Set(targets.filter((target) => target.visible).map((target) => target.nodeId));
}

function visibleRegions<Value extends { readonly visible: boolean }>(
  regions: readonly Value[],
): readonly Value[] {
  return regions.filter((region) => region.visible);
}

function isSelectedTabNode(node: {
  readonly role: string;
  readonly state: { readonly selected: boolean };
}): boolean {
  return node.role === "tab" && node.state.selected;
}

function hasVisibleContentRegion(
  regions: readonly {
    readonly clipRect?: { readonly width: number } | null;
    readonly targetId: bigint;
  }[],
  targetId: bigint,
): boolean {
  return regions.some(
    (region) => region.targetId === targetId && (region.clipRect?.width ?? 0) > 0,
  );
}

describe("independent SyTUI second consumer", () => {
  it("mounts the public facade with reusable widgets and tears down cleanly", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const terminal = createPublicDashboardTerminalApp({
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
    });

    expect(terminal.app).not.toHaveProperty("app");
    expect(terminal.app).not.toHaveProperty("host");
    const started = await terminal.app.start();
    let artifacts = requireDefined(terminal.app.interaction.artifacts);
    expect(started.framesWritten).toBe(1);
    expect(artifacts.bindings.map((binding) => binding.id)).toEqual(
      expect.arrayContaining(["dialog.open", "sidebar.select", "tabs.select", "table.select"]),
    );
    const accessibleNodes = new Map(artifacts.accessibility.nodes.map((node) => [node.id, node]));
    expect(accessibleNodes.get("902")?.actions).toContain("activate");
    expect(accessibleNodes.get("908")?.role).toBe("textbox");
    const boundTargetIds = artifacts.bindings
      .map((binding) => binding.targetId)
      .filter((targetId): targetId is bigint => targetId !== undefined)
      .map((targetId) => targetId.toString(10));
    expect(boundTargetIds.every((targetId) => accessibleNodes.has(targetId))).toBe(true);

    const keyboard = terminal.consumer.dispatch(commandInvocation("tabs.select", 302n, "keyboard"));
    expect(keyboard.ok).toBe(true);
    expect(terminal.consumer.snapshot().tabs.activeIndex).toBe(1);
    await terminal.app.whenIdle();

    artifacts = requireDefined(terminal.app.interaction.artifacts);
    const tabRegion = requireDefined(targetRegionByAccessibility(artifacts, "tab", "output"));
    const pointerPress = terminal.app.interaction.dispatch({
      type: "mouse",
      action: "press",
      button: "primary",
      column: tabRegion.rect.column,
      row: tabRegion.rect.row,
      delta: 0,
      modifiers: [],
      routeGeneration: "1",
    });
    const pointer = await terminal.app.interaction.dispatchAsync({
      type: "mouse",
      action: "release",
      button: "primary",
      column: tabRegion.rect.column,
      row: tabRegion.rect.row,
      delta: 0,
      modifiers: [],
      routeGeneration: "1",
    });
    expect(pointerPress.ok).toBe(true);
    expect(pointer.ok).toBe(true);
    expect(terminal.consumer.snapshot().tabs.activeIndex).toBe(2);
    await terminal.app.whenIdle();

    const closed = await terminal.close();
    expect(closed.outcome).toBe("closed");
    expect(output.bytes.length).toBeGreaterThan(0);
    expect(input.rawCalls).toEqual([true, false]);
    expect(
      terminal.consumer.dispatch(commandInvocation("tabs.select", 301n, "keyboard")),
    ).toMatchObject({ ok: false, error: { code: "controller-disposed" } });
  });

  it("routes public actions and preserves styled Unicode output", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const consumer = createPublicDashboardConsumer();
    const calls: UIActionContext[] = [];
    const handlerState = { activations: 0, dialogOpen: false };
    let firstOpenStarted = false;
    let firstOpenFinished = false;
    let releaseFirstOpen: (() => void) | undefined;
    const firstOpenGate = new Promise<void>((resolve) => {
      releaseFirstOpen = resolve;
    });
    const source: AppSource<ReturnType<typeof consumer.source.getSnapshot>> = {
      getSnapshot: () => consumer.source.getSnapshot(),
      subscribe: (listener) => consumer.source.subscribe(listener),
      render: (state, context?: RenderContext) =>
        Stack({
          children: [consumer.source.render(state, context), Text({ text: "▁▂█", tone: "accent" })],
        }),
      dispose: () => consumer.source.dispose?.(),
    };
    const app = createApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        output,
        resourceProfile,
      },
      styleEnvironment: {
        ascii: false,
        colorDepth: "truecolor",
        noColor: false,
      },
      actions: {
        "dialog.open": async (context) => {
          calls.push(context);
          handlerState.activations += 1;
          firstOpenStarted = true;
          await firstOpenGate;
          firstOpenFinished = true;
          handlerState.dialogOpen = requireSuccess(
            consumer.controllers.dialog.open("public-action"),
          ).open;
        },
        "dialog.close": (context) => {
          calls.push(context);
          handlerState.dialogOpen = requireSuccess(consumer.controllers.dialog.close()).open;
        },
      },
      source,
    });

    await app.start();
    let artifacts = requireDefined(app.interaction.artifacts);
    const openButton = requireDefined(targetRegion(artifacts.hitRegions, 902n));
    const pointerPress = await app.interaction.dispatchAsync({
      type: "mouse",
      action: "press",
      button: "primary",
      column: openButton.rect.column,
      row: openButton.rect.row,
      delta: 0,
      modifiers: [],
      routeGeneration: "1",
    });
    expect(pointerPress.ok).toBe(true);
    const pointerRelease = app.interaction.dispatchAsync({
      type: "mouse",
      action: "release",
      button: "primary",
      column: openButton.rect.column,
      row: openButton.rect.row,
      delta: 0,
      modifiers: [],
      routeGeneration: "1",
    });
    await waitForCondition(() => firstOpenStarted);
    expect(firstOpenStarted).toBe(true);
    expect(firstOpenFinished).toBe(false);
    expect(handlerState.dialogOpen).toBe(false);
    requireDefined(releaseFirstOpen)();
    expect((await pointerRelease).ok).toBe(true);
    await app.whenIdle();
    expect(handlerState).toMatchObject({ activations: 1, dialogOpen: true });
    expect(firstOpenFinished).toBe(true);
    expect(calls.map((context) => context.inputRoute)).toEqual(["pointer"]);
    expect(consumer.snapshot().dialog.open).toBe(true);

    const rawOutput = new TextDecoder().decode(Uint8Array.from(output.bytes));
    const cyanSgr = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;]*36(?:;[0-9]+)*m`, "u");
    expect(rawOutput).toMatch(cyanSgr);
    const plainOutput = visibleOutput(output.bytes);
    expect(plainOutput).toContain("▁▂█");
    expect(isAscii(plainOutput)).toBe(false);

    const escaped = await app.interaction.dispatchAsync({
      type: "key",
      key: "Escape",
      modifiers: [],
      routeGeneration: "1",
    });
    expect(escaped).toMatchObject({ ok: true, value: { handled: true, route: "keyboard" } });
    await app.whenIdle();
    expect(handlerState.dialogOpen).toBe(false);

    const reopened = await app.interaction.dispatchAsync({
      type: "key",
      key: "Enter",
      modifiers: [],
      routeGeneration: "1",
    });
    expect(reopened).toMatchObject({ ok: true, value: { handled: true, route: "keyboard" } });
    await app.whenIdle();
    expect(handlerState).toMatchObject({ activations: 2, dialogOpen: true });
    expect(calls.map((context) => context.inputRoute)).toEqual(["pointer", "keyboard", "keyboard"]);
    expect(consumer.snapshot().dialog.open).toBe(true);

    await app.close();
  });

  it("renders public selection markers with Unicode and ASCII terminal fallbacks", async () => {
    const unicodeInput = new TestInput();
    const unicodeOutput = new TestOutput();
    const unicodeTerminal = createPublicDashboardTerminalApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: unicodeInput,
        output: unicodeOutput,
        resourceProfile,
      },
      styleEnvironment: {
        ascii: false,
        colorDepth: "truecolor",
        noColor: false,
      },
    });

    await unicodeTerminal.app.start();
    expect(latestVisibleOutput(unicodeOutput)).toMatch(selectionMarkerFor("sypi", "\u25B8"));
    expect(latestVisibleOutput(unicodeOutput)).not.toMatch(selectionMarkerFor("sytui", "\u25B8"));

    unicodeOutput.bytes.length = 0;
    unicodeOutput.writes.length = 0;
    expect(
      unicodeTerminal.consumer.dispatch(commandInvocation("sidebar.select", 202n, "keyboard")),
    ).toMatchObject({ ok: true });
    await unicodeTerminal.app.whenIdle();
    const selectedUnicode = latestVisibleOutput(unicodeOutput);
    expect(selectedUnicode).toMatch(selectionMarkerFor("sytui", "\u25B8"));
    expect(selectedUnicode).not.toMatch(selectionMarkerFor("sypi", "\u25B8"));
    expect(isAscii(selectedUnicode)).toBe(false);
    await unicodeTerminal.close();

    const asciiInput = new TestInput();
    const asciiOutput = new TestOutput();
    const asciiTerminal = createPublicDashboardTerminalApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          noColor: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: asciiInput,
        output: asciiOutput,
        resourceProfile,
      },
      styleEnvironment: {
        ascii: true,
        colorDepth: "monochrome",
        noColor: true,
      },
    });

    await asciiTerminal.app.start();
    expect(latestVisibleOutput(asciiOutput)).toMatch(selectionMarkerFor("sypi", ">"));
    expect(latestVisibleOutput(asciiOutput)).not.toMatch(selectionMarkerFor("sytui", ">"));

    asciiOutput.bytes.length = 0;
    asciiOutput.writes.length = 0;
    expect(
      asciiTerminal.consumer.dispatch(commandInvocation("sidebar.select", 202n, "keyboard")),
    ).toMatchObject({ ok: true });
    await asciiTerminal.app.whenIdle();
    const selectedAscii = latestVisibleOutput(asciiOutput);
    expect(selectedAscii).toMatch(selectionMarkerFor("sytui", ">"));
    expect(selectedAscii).not.toMatch(selectionMarkerFor("sypi", ">"));
    expect(isAscii(selectedAscii)).toBe(true);
    await asciiTerminal.close();
  });

  it("lowers the public frame for ASCII and no-color terminals", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const source: AppSource<null> = {
      dispose: () => {},
      getSnapshot: () => null,
      subscribe: () => () => undefined,
      render: () => Text({ glyph: "border", text: "─", tone: "accent" }),
    };
    const app = createApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          noColor: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        output,
        resourceProfile,
      },
      styleEnvironment: {
        ascii: true,
        colorDepth: "monochrome",
        noColor: true,
      },
      source,
    });

    const started = await app.start();
    expect(started.framesWritten).toBe(1);
    const rawOutput = new TextDecoder().decode(Uint8Array.from(output.bytes));
    const sgr = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;]*m`, "u");
    const sgrMatches = [...rawOutput.matchAll(new RegExp(sgr.source, "gu"))].map(
      ([match]) => match,
    );
    expect([...new Set(sgrMatches)]).toEqual([`${String.fromCodePoint(0x1b)}[0m`]);
    expect(visibleOutput(output.bytes)).toBe("-");

    await app.close();
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("keeps the public dashboard responsive across bounded live resizes", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    output.setViewport(20, 24);
    const terminal = createPublicDashboardTerminalApp({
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
    });

    const started = await terminal.app.start();
    let artifacts = requireDefined(terminal.app.interaction.artifacts);
    let visibleNodeIds = visibleTargetIds(artifacts.targets);
    let visibleFocusableTargetIds = visibleFocusableIds(artifacts.targets);
    let visibleHitRegions = visibleRegions(artifacts.hitRegions);
    const terminalText = visibleOutput(output.bytes);
    const expectedTabText = new Map([
      [20, "ovw"],
      [40, "ovw"],
      [80, "overview"],
      [120, "overview"],
    ]);

    expect(started.state).toBe("active");
    for (const [role, name] of [
      ["listitem", "sypi"],
      ["tab", "overview"],
      ["row", "row 401"],
      ["textbox", "filter jobs"],
    ] as const) {
      const nodeId = requireDefined(accessibleNodeId(artifacts, role, name));
      expect(visibleNodeIds.has(nodeId)).toBe(true);
      expect(visibleFocusableTargetIds.has(nodeId)).toBe(true);
    }
    expect(hasVisibleContentRegion(visibleHitRegions, 905n)).toBe(true);
    expect(terminalText).toContain("sytui");
    expect(terminalText).toContain("build");
    expect(terminalText).toContain("ovw");

    expect(
      terminal.consumer.dispatch(commandInvocation("tabs.select", 303n, "keyboard")),
    ).toMatchObject({ ok: true });
    await terminal.app.whenIdle();

    const assertViewport = (columns: number): void => {
      expect(terminal.app.interaction.snapshot.viewport).toEqual({ columns, rows: 24 });
      artifacts = requireDefined(terminal.app.interaction.artifacts);
      visibleNodeIds = visibleTargetIds(artifacts.targets);
      visibleFocusableTargetIds = visibleFocusableIds(artifacts.targets);
      visibleHitRegions = visibleRegions(artifacts.hitRegions);
      for (const [role, name] of [
        ["listitem", "sypi"],
        ["tab", "output"],
        ["row", "row 401"],
        ["textbox", "filter jobs"],
      ] as const) {
        const nodeId = requireDefined(accessibleNodeId(artifacts, role, name));
        expect(visibleNodeIds.has(nodeId)).toBe(true);
        expect(visibleFocusableTargetIds.has(nodeId)).toBe(true);
      }
      expect(targetRegionByAccessibility(artifacts, "tab", "overview")).toBeDefined();
      expect(targetRegionByAccessibility(artifacts, "tab", "output")).toBeDefined();
      const content = requireDefined(visibleHitRegions.find((region) => region.targetId === 905n));
      const geometry = requireDefined(
        new Map([
          [20, { column: 0, width: 20 }],
          [40, { column: 24, width: 16 }],
          [80, { column: 24, width: 56 }],
          [120, { column: 24, width: 96 }],
        ]).get(columns),
      );
      expect(content.rect.column).toBe(geometry.column);
      expect(content.rect.width).toBe(geometry.width);
      const selectedTabs = artifacts.accessibility.nodes.filter(isSelectedTabNode);
      expect(selectedTabs.map((node) => node.name)).toEqual(["output"]);
      const tabs = artifacts.accessibility.nodes.filter((node) => node.role === "tab");
      expect(tabs.map((node) => node.name)).toEqual(["overview", "activity", "output"]);
      expect(artifacts.accessibility.nodes.find((node) => node.role === "tablist")?.value).toBe(
        "output",
      );
      expect(artifacts.accessibility.nodes.find((node) => node.role === "tabpanel")?.value).toBe(
        "output",
      );
      const outputTab = requireDefined(targetRegionByAccessibility(artifacts, "tab", "output"));
      expect(requireDefined(outputTab.clipRect).width).toBeGreaterThanOrEqual(4);
      expect(latestVisibleOutput(output)).toContain(requireDefined(expectedTabText.get(columns)));
      for (const region of visibleHitRegions.filter((candidate) => candidate.clipRect)) {
        const clipRect = requireDefined(region.clipRect);
        expect(clipRect.column).toBeGreaterThanOrEqual(0);
        expect(clipRect.column + clipRect.width).toBeLessThanOrEqual(columns);
      }
    };

    for (const columns of [40, 80, 120, 20]) {
      const resized = terminal.app.interaction.dispatch({
        type: "resize",
        columns,
        rows: 24,
        routeGeneration: "1",
      });
      expect(resized.ok).toBe(true);
      await terminal.app.invalidate();
      await terminal.app.whenIdle();
      assertViewport(columns);
    }

    const tab = requireDefined(targetRegionByAccessibility(artifacts, "tab", "activity"));
    const pointerPress = terminal.app.interaction.dispatch({
      type: "mouse",
      action: "press",
      button: "primary",
      column: tab.rect.column,
      row: tab.rect.row,
      delta: 0,
      modifiers: [],
      routeGeneration: "1",
    });
    const pointer = await terminal.app.interaction.dispatchAsync({
      type: "mouse",
      action: "release",
      button: "primary",
      column: tab.rect.column,
      row: tab.rect.row,
      delta: 0,
      modifiers: [],
      routeGeneration: "1",
    });
    expect(pointerPress.ok).toBe(true);
    expect(pointer.ok).toBe(true);
    await terminal.app.whenIdle();
    expect(terminal.consumer.snapshot().tabs.activeIndex).toBe(1);

    await terminal.app.close();
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("selects an explicit public viewport before nested output dimensions", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    output.setViewport(120, 40);
    const terminal = createPublicDashboardTerminalApp({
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
      render: { defaultViewport: { columns: 48, rows: 12 } },
    });

    expect(terminal.app.interaction.snapshot.viewport).toEqual({ columns: 48, rows: 12 });
    await terminal.app.start();
    expect(latestVisibleOutput(output)).toContain("ovw");
    await terminal.close();
  });

  it("keeps modal and text actions on the public facade path", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const terminal = createPublicDashboardTerminalApp({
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
    });

    await terminal.app.start();
    let artifacts = requireDefined(terminal.app.interaction.artifacts);
    expect(artifacts.focusScopes.some((scope) => scope.modal === true)).toBe(false);
    expect(artifacts.accessibility.nodes.some((node) => node.role === "dialog")).toBe(false);

    const opened = terminal.consumer.dispatch(commandInvocation("dialog.open", 902n, "keyboard"));
    expect(opened.ok).toBe(true);
    await terminal.app.whenIdle();

    artifacts = requireDefined(terminal.app.interaction.artifacts);
    expect(artifacts.focusScopes.some((scope) => scope.modal === true)).toBe(true);
    const confirm = requireDefined(targetRegion(artifacts.hitRegions, 910n));
    for (const action of ["press", "release"] as const) {
      const result = await terminal.app.interaction.dispatchAsync({
        type: "mouse",
        action,
        button: "primary",
        column: confirm.rect.column,
        row: confirm.rect.row,
        delta: 0,
        modifiers: [],
        routeGeneration: "1",
      });
      expect(result.ok).toBe(true);
    }
    expect(terminal.consumer.snapshot().dialog.open).toBe(false);
    await terminal.app.whenIdle();
    artifacts = requireDefined(terminal.app.interaction.artifacts);
    expect(artifacts.focusScopes.some((scope) => scope.modal === true)).toBe(false);
    expect(artifacts.accessibility.nodes.some((node) => node.role === "dialog")).toBe(false);

    const reopened = terminal.consumer.dispatch(commandInvocation("dialog.open", 902n, "keyboard"));
    expect(reopened.ok).toBe(true);
    await terminal.app.whenIdle();
    const escaped = await terminal.app.interaction.dispatchAsync({
      type: "key",
      key: "Escape",
      modifiers: [],
      routeGeneration: "1",
    });
    expect(escaped).toMatchObject({ ok: true, value: { handled: true, route: "keyboard" } });
    expect(terminal.consumer.snapshot().dialog.open).toBe(false);
    await terminal.app.whenIdle();
    artifacts = requireDefined(terminal.app.interaction.artifacts);
    expect(artifacts.focusScopes.some((scope) => scope.modal === true)).toBe(false);
    expect(artifacts.accessibility.nodes.some((node) => node.role === "dialog")).toBe(false);

    const editor = requireDefined(targetRegion(artifacts.hitRegions, 908n));
    for (const action of ["press", "release"] as const) {
      const result = await terminal.app.interaction.dispatchAsync({
        type: "mouse",
        action,
        button: "primary",
        column: editor.rect.column,
        row: editor.rect.row,
        delta: 0,
        modifiers: [],
        routeGeneration: "1",
      });
      expect(result.ok).toBe(true);
    }
    expect(terminal.app.interaction.snapshot.focusedNodeId).toBe(908n);
    expect(
      terminal.app.interaction.dispatch({ type: "text", text: "run", routeGeneration: "1" }),
    ).toMatchObject({ ok: true, value: { handled: true, route: "text" } });
    expect(
      terminal.app.interaction.dispatch({ type: "paste", text: "-now", routeGeneration: "1" }),
    ).toMatchObject({ ok: true, value: { handled: true, route: "paste" } });
    expect(terminal.consumer.snapshot().search.value).toBe("run-now");
    expect(
      terminal.app.interaction.dispatch({
        type: "key",
        key: "Backspace",
        modifiers: [],
        routeGeneration: "1",
      }),
    ).toMatchObject({ ok: true, value: { handled: true, route: "keyboard" } });
    expect(terminal.consumer.snapshot().search.value).toBe("run-no");

    await terminal.close();
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("repaints from an application-owned source mutation without input", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const terminal = createPublicDashboardTerminalApp({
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
    });

    await terminal.app.start();
    const writesBeforeMutation = output.writes.length;
    terminal.consumer.updateStatus("source refreshed");
    await terminal.app.whenIdle();

    expect(output.writes.length).toBeGreaterThan(writesBeforeMutation);
    expect(latestVisibleOutput(output)).toContain("source refreshed");
    expect(terminal.consumer.snapshot().status).toBe("source refreshed");
    expect(terminal.app.snapshot.inputEvents).toBe(0);
    await terminal.close();
  });

  it("keeps a disabled public input inert", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const terminal = createPublicDashboardTerminalApp({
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
    });

    await terminal.app.start();
    terminal.consumer.setSearchEnabled(false);
    await terminal.app.whenIdle();
    const artifacts = requireDefined(terminal.app.interaction.artifacts);
    expect(terminal.consumer.snapshot().searchDisabled).toBe(true);
    expect(artifacts.targets.find((target) => target.nodeId === 908n)?.disabled).toBe(true);
    const text = await terminal.app.interaction.dispatchAsync({
      type: "text",
      text: "inert",
      routeGeneration: "1",
    });
    expect(text).toMatchObject({ ok: true, value: { handled: false, route: "text" } });
    expect(terminal.consumer.snapshot().search.value).toBe("");
    await terminal.close();
  });

  it("edits Unicode graphemes and quits through the public runApp boundary", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const terminal = createPublicDashboardTerminalApp({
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
    });

    await terminal.app.start();
    const editor = requireDefined(
      targetRegion(requireDefined(terminal.app.interaction.artifacts).hitRegions, 908n),
    );
    for (const action of ["press", "release"] as const) {
      expect(
        await terminal.app.interaction.dispatchAsync({
          type: "mouse",
          action,
          button: "primary",
          column: editor.rect.column,
          row: editor.rect.row,
          delta: 0,
          modifiers: [],
          routeGeneration: "1",
        }),
      ).toMatchObject({ ok: true });
    }
    await terminal.app.interaction.dispatchAsync({
      type: "text",
      text: "a界\u{1F642}",
      routeGeneration: "1",
    });
    expect(terminal.consumer.snapshot().search.value).toBe("a界\u{1F642}");
    await terminal.app.interaction.dispatchAsync({
      type: "key",
      key: "Backspace",
      modifiers: [],
      routeGeneration: "1",
    });
    expect(terminal.consumer.snapshot().search.value).toBe("a界");
    await terminal.close();

    const runInput = new TestInput();
    const runOutput = new TestOutput();
    const running = runPublicDashboardApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: runInput,
        output: runOutput,
        resourceProfile,
      },
    });
    await waitForInput(runInput);
    runInput.emitData(Uint8Array.of(3));
    const receipt = await running;
    expect(receipt.outcome).toBe("closed");
    expect(runOutput.bytes.length).toBeGreaterThan(0);
    expect(runInput.rawCalls).toEqual([true, false]);
  });

  it("routes multiline Enter and Ctrl editing through the public input binding", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const controller = new TextInputController({ value: "abc" });
    const source: AppSource<typeof controller.snapshot> = {
      getSnapshot: () => controller.snapshot,
      render: (state) =>
        Stack({
          children: [
            Input({
              id: 701n,
              label: "notes",
              controller,
              multiline: true,
              bindings: [],
              value: state.value,
            }),
          ],
        }),
      subscribe: (listener) => controller.subscribe(() => listener()),
      dispose: () => {
        controller.dispose();
      },
    };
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
      inputBinding: { nodeId: 701n, controller, multiline: true },
      source,
    });

    await app.start();
    expect(app.interaction.snapshot.focusedNodeId).toBe(701n);
    expect(
      await app.interaction.dispatchAsync({
        type: "key",
        key: "Enter",
        modifiers: [],
        routeGeneration: "1",
      }),
    ).toMatchObject({ ok: true, value: { handled: true, route: "keyboard" } });
    expect(controller.snapshot.value).toBe("abc\n");

    for (const key of ["a", "f", "h"] as const) {
      expect(
        await app.interaction.dispatchAsync({
          type: "key",
          key,
          modifiers: ["ctrl"],
          routeGeneration: "1",
        }),
      ).toMatchObject({ ok: true, value: { handled: true, route: "keyboard" } });
    }
    expect(controller.snapshot.value).toBe("bc\n");
    expect(controller.snapshot.cursor).toBe(0);
    await app.close();
  });

  it("preserves complete keyboard and pointer action context at the public boundary", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const contexts: UIActionContext[] = [];
    const source: AppSource<null> = {
      getSnapshot: () => null,
      render: () =>
        Button({
          id: 751n,
          label: "context probe",
          bindings: [
            createActionBinding({
              commandId: "context.probe",
              keyboardRoutes: [{ keys: ["Control+K"] }],
              pointerRoutes: [{ gesture: "context", button: "secondary" }],
            }),
          ],
          children: Text({ text: "probe" }),
        }),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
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
      actions: {
        "context.probe": (context) => {
          contexts.push(context);
        },
      },
      source,
    });

    await app.start();
    const artifacts = requireDefined(app.interaction.artifacts);
    const region = requireDefined(targetRegion(artifacts.hitRegions, 751n));
    expect(
      await app.interaction.dispatchAsync({
        type: "key",
        key: "k",
        modifiers: ["ctrl"],
        routeGeneration: "1",
      }),
    ).toMatchObject({ ok: true, value: { handled: true, route: "keyboard" } });
    for (const action of ["press", "release"] as const) {
      expect(
        await app.interaction.dispatchAsync({
          type: "mouse",
          action,
          button: "secondary",
          column: region.rect.column,
          row: region.rect.row,
          delta: 0,
          modifiers: [],
          routeGeneration: "1",
        }),
      ).toMatchObject({ ok: true });
    }

    expect(contexts).toHaveLength(2);
    expect(contexts[0]).toMatchObject({
      commandId: "context.probe",
      inputRoute: "keyboard",
      nodeId: "751",
      key: "k",
      modifiers: ["control"],
      sequence: [{ key: "k", modifiers: ["control"] }],
    });
    expect(contexts[1]).toMatchObject({
      commandId: "context.probe",
      inputRoute: "pointer",
      nodeId: "751",
      gesture: "context",
      button: "secondary",
    });
    await app.close();
  });

  it("reports an explicit process-listener cleanup failure through public runApp", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    processHooks.removeFailures.add("SIGINT");
    const running = runPublicDashboardApp({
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
        interrupts: { process: processHooks },
      },
    });

    await waitForInput(input);
    input.emitData(Uint8Array.of(3));

    await expect(running).rejects.toMatchObject({ name: "AggregateError" });
    expect(processHooks.removeAttempts).toEqual([
      "SIGINT",
      "SIGTERM",
      "SIGHUP",
      "SIGQUIT",
      "SIGABRT",
      "SIGPIPE",
    ]);
  });
});
