import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  composeCellFrame,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CellFrameInput,
  type StyleEnvironment,
} from "@sytui/core";
import type { CellFrame, ResourceProfile, RouteEvidence, TerminalTransaction } from "@sytui/spec";
import {
  CapabilityLedger,
  CONPTY_ADAPTER,
  createTerminalApp,
  createNodeTerminalApp,
  encodeTerminalTransaction,
  InputInteractionHost,
  InputParser,
  ModeLeaseManager,
  NodeTerminalHost,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  type StdioInputStream,
  type StdioOutputStream,
  type NodeTerminalApp,
  type NodeTerminalAppAdvancedAssembly,
  type NodeTerminalAppFactoryOptions,
  TerminalAppFacade,
  TerminalSession,
  normalizeTerminalResourceProfile,
  type NodeTerminalHandle,
  type TerminalAppFactoryOptions,
  type TerminalAppSourceRenderContext,
  type TerminalResourceProfile,
  type WriterSink,
} from "../src/index.ts";

const HASH = "a".repeat(64);

function route(): RouteEvidence {
  return {
    routeId: "factory-route",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "factory-terminal",
        version: "0.1",
        configurationHash: HASH,
      },
    ],
  };
}

function resource(): ResourceProfile {
  return {
    profileId: "factory-test",
    revision: "0.1",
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
}

const terminalResourceProfile: TerminalResourceProfile = {
  profileId: "terminal-only",
  revision: "0.1",
  outputBytes: 4_096,
  terminalOperations: 256,
  writeBoundaries: 256,
};

function advancedInputs(): Readonly<{
  readonly assembly: NodeTerminalAppAdvancedAssembly;
  readonly host: NodeTerminalHost;
}> {
  const terminalRoute = route();
  const capabilities = new CapabilityLedger({
    route: terminalRoute.routeId,
    routeGeneration: terminalRoute.routeGeneration,
  });
  const writer = new SerializedWriter(emptySink());
  const session = new TerminalSession({
    parser: new InputParser({ routeGeneration: terminalRoute.routeGeneration }),
    writer,
    modes: new ModeLeaseManager(),
    routeGeneration: terminalRoute.routeGeneration,
    surfaceId: "factory-test",
  });
  const probes = new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return Object.freeze({ ...context, release: () => undefined });
      },
    },
    querySink: { send: () => undefined },
  });
  const handle: NodeTerminalHandle = {
    open: () => ({ outcome: "opened" }),
    read: () => ({ outcome: "eof" }),
    close: () => ({ outcome: "closed" }),
  };
  const routeConfiguration = {
    kind: "posix-tty" as const,
    adapterVersion: "0.1" as const,
    configurationRevision: "0.1" as const,
    route: terminalRoute,
    profile: {
      kind: "posix-tty" as const,
      revision: "0.1" as const,
      terminfoProfile: "xterm-256color",
    },
  };
  const teardown = {
    scheduler: {
      schedule: () => ({ expired: new Promise<void>(() => undefined), cancel: () => undefined }),
    },
    timeoutMs: 5_000,
  };
  const assembly: NodeTerminalAppAdvancedAssembly = Object.freeze({
    adapter: POSIX_TTY_ADAPTER,
    capabilities,
    clock: { now: () => 0 },
    handle,
    probes,
    profile: { kind: "terminfo" as const, name: "xterm-256color" },
    routeConfiguration,
    selection: {
      kind: "posix-tty" as const,
      adapter: POSIX_TTY_ADAPTER,
      profile: { kind: "terminfo" as const, name: "xterm-256color" },
      rawMode: true,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    },
    session,
    stdio: null,
    teardown,
    writer,
  });
  const host = new NodeTerminalHost({
    adapter: assembly.adapter,
    capabilities: assembly.capabilities,
    clock: assembly.clock,
    handle: assembly.handle,
    probes: assembly.probes,
    route: assembly.routeConfiguration,
    session: assembly.session,
    teardown: assembly.teardown,
  });
  return Object.freeze({ assembly, host });
}

function inputs(): Readonly<{
  readonly host: NodeTerminalHost;
  readonly session: TerminalSession;
}> {
  const injected = advancedInputs();
  return Object.freeze({ host: injected.host, session: injected.assembly.session });
}

function advancedOptions(
  assembly: NodeTerminalAppAdvancedAssembly,
): NodeTerminalAppFactoryOptions<string, string> {
  return {
    advanced: assembly,
    renderRoot: () => frame(),
    resourceProfile: resource(),
    source: {
      getSnapshot: () => "root",
      render: (state: string) => state,
      subscribe: () => () => undefined,
    },
  };
}

function withUnsupportedPosixProfile(
  assembly: NodeTerminalAppAdvancedAssembly,
): NodeTerminalAppAdvancedAssembly {
  if (assembly.routeConfiguration.kind !== "posix-tty" || assembly.selection.kind !== "posix-tty") {
    throw new Error("advanced fixture did not select a POSIX route");
  }
  return {
    ...assembly,
    routeConfiguration: {
      ...assembly.routeConfiguration,
      profile: {
        kind: "posix-tty" as const,
        revision: "0.1" as const,
        terminfoProfile: "vt100",
      },
    },
    selection: {
      ...assembly.selection,
      profile: { kind: "terminfo" as const, name: "vt100" },
    },
  };
}

function alternateProbe(capabilities: CapabilityLedger): ProbeBroker {
  return new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return Object.freeze({ ...context, release: () => undefined });
      },
    },
    querySink: { send: () => undefined },
  });
}

function emptySink(): WriterSink {
  return {
    write: (bytes, offset) => ({ status: "accepted", acceptedBytes: bytes.byteLength - offset }),
    close: () => undefined,
  };
}

function interaction(): InputInteractionHost {
  return new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
}

class FactoryInput extends EventEmitter implements StdioInputStream {
  columns = 80;
  isTTY = true;
  isRaw = false;
  rows = 24;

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

class NoRawInput extends EventEmitter implements StdioInputStream {
  isTTY = true;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }
}

class ThrowingTTYInput extends EventEmitter implements StdioInputStream {
  get isTTY(): boolean {
    throw new Error("tty probe failed");
  }

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }
}

class FactoryOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns: number | undefined = 80;
  rows: number | undefined = 24;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

class FactoryJobControlSource {
  readonly #listeners = new Map<string, Set<() => void>>();

  on(event: string, listener: () => void): void {
    const listeners = this.#listeners.get(event) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
  }

  removeListener(event: string, listener: () => void): void {
    this.#listeners.get(event)?.delete(listener);
  }

  emit(event: string): void {
    for (const listener of this.#listeners.get(event) ?? []) listener();
  }

  listenerCount(event: string): number {
    return this.#listeners.get(event)?.size ?? 0;
  }
}

function factoryOptions(input: StdioInputStream, output: StdioOutputStream) {
  return {
    input,
    output,
    renderRoot: () => frame(),
    resourceProfile: resource(),
    source: {
      getSnapshot: () => "root",
      render: (state: string) => state,
      subscribe: () => () => undefined,
    },
  };
}

function requireAddedResizeListener(listenersBefore: readonly unknown[]): () => void {
  const listener = process
    .listeners("SIGWINCH")
    .find((candidate) => !listenersBefore.includes(candidate));
  if (listener === undefined) throw new Error("expected a standard resize listener");
  return () => {
    Reflect.apply(listener, process, []);
  };
}

function withProcessEnvironment(
  values: Readonly<{ readonly noColor?: string; readonly term?: string }>,
  callback: () => void,
): void {
  const previousNoColor = process.env.NO_COLOR;
  const previousTerm = process.env.TERM;
  try {
    if (values.noColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = values.noColor;
    if (values.term === undefined) delete process.env.TERM;
    else process.env.TERM = values.term;
    callback();
  } finally {
    if (previousNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = previousNoColor;
    if (previousTerm === undefined) delete process.env.TERM;
    else process.env.TERM = previousTerm;
  }
}

async function withSshTty(callback: () => Promise<void>): Promise<void> {
  const previousSshTty = process.env.SSH_TTY;
  try {
    process.env.SSH_TTY = "/dev/pts/9";
    await callback();
  } finally {
    if (previousSshTty === undefined) delete process.env.SSH_TTY;
    else process.env.SSH_TTY = previousSshTty;
  }
}

function frame(): CellFrame {
  const input: CellFrameInput = {
    frameId: "1",
    sceneRevision: "1",
    columns: 1,
    rows: 1,
    unicodeProfileHash: HASH,
    themeProfileHash: HASH,
    cursor: null,
    links: [],
    spans: [
      {
        id: "factory-span",
        row: 0,
        startColumn: 0,
        width: 1,
        text: "x",
        linkId: null,
        semanticOwner: "surface",
        hitOwner: null,
      },
    ],
  };
  const result = composeCellFrame(input);
  if (!result.ok) throw new Error(`unexpected frame error: ${result.error.code}`);
  return result.value;
}

function acceptedRoute(runtime: NodeTerminalApp<string, string>): RouteEvidence {
  const accepted = runtime.host.snapshot.acceptedRoute;
  if (accepted === null) throw new Error("expected an accepted route");
  return accepted.route;
}

function transaction(runtime: NodeTerminalApp<string, string>): TerminalTransaction {
  const encoded = encodeTerminalTransaction({
    transactionId: "2",
    targetFrame: frame(),
    routeEvidence: acceptedRoute(runtime),
    capabilitySnapshot: runtime.capabilities.snapshot.capabilities,
    resourceProfile: resource(),
    modeEpoch: runtime.session.snapshot.mode.epoch,
    profile: runtime.selection.profile,
  });
  if (!encoded.ok) throw new Error(`unexpected transaction error: ${encoded.error.code}`);
  return encoded.value;
}

describe("terminal app factory", () => {
  it("suspends the session before job-control stop and repaints after continue", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const signals = new FactoryJobControlSource();
    const lifecycle: string[] = [];
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      jobControl: true,
      jobControlResume: () => lifecycle.push("resume"),
      jobControlStop: () => lifecycle.push("stop"),
      jobControlSuspended: () => lifecycle.push("suspended"),
      jobControlSource: signals,
    });

    await runtime.host.open();
    expect(signals.listenerCount("SIGTSTP")).toBe(1);
    expect(runtime.session.snapshot.state).toBe("active");

    signals.emit("SIGTSTP");
    expect(runtime.session.snapshot.state).toBe("suspended");
    expect(runtime.stdio?.modes.snapshot.suspended).toBe(true);
    expect(lifecycle).toEqual(["suspended", "stop"]);

    signals.emit("SIGCONT");
    expect(runtime.session.snapshot.state).toBe("active");
    expect(runtime.stdio?.modes.snapshot.suspended).toBe(false);
    expect(lifecycle).toEqual(["suspended", "stop", "resume"]);

    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(signals.listenerCount("SIGTSTP")).toBe(0);
    expect(signals.listenerCount("SIGCONT")).toBe(0);
  });

  it("fills host-owned limits from a terminal-only resource profile", () => {
    const normalized = normalizeTerminalResourceProfile(terminalResourceProfile);
    const legacy = normalizeTerminalResourceProfile(resource());

    expect(normalized).toMatchObject({
      ...terminalResourceProfile,
      memoryBytes: 16_777_216,
      sceneNodes: 4_096,
      pendingTasks: 64,
    });
    expect(legacy).toMatchObject({
      profileId: "factory-test",
      outputBytes: 1_048_576,
      memoryBytes: 16_777_216,
      sceneNodes: 4_096,
      pendingTasks: 64,
    });
  });

  it("downgrades an ambient SSH PTY to the route-safe mode floor", async () => {
    await withSshTty(async () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      });

      expect(runtime.selection).toMatchObject({
        kind: "posix-tty",
        route: "ssh",
        modes: { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false },
      });
      await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
      expect(runtime.host.snapshot.acceptedRoute).toMatchObject({
        route: { topology: [{ kind: "ssh" }] },
      });
      await runtime.host.close();
    });
  });

  it("carries route-scoped mode evidence through the high-level factory", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        capabilities: { mouse: true, route: "tmux" },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        route: "tmux",
        term: "screen-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "posix-tty",
      route: "tmux",
      modes: { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: true },
    });
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(new TextDecoder().decode(Uint8Array.from(output.bytes))).toContain(
      "\u001b[?1002h\u001b[?1006h",
    );

    const pendingRead = runtime.host.read();
    input.emit("data", "\u001b[<0;1;1M");
    await expect(pendingRead).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "mouse" }],
    });
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it.each([
    {
      label: "tmux without a mouse witness in auto mode",
      route: "tmux" as const,
      capabilities: {},
      mouseCapture: "auto" as const,
      expected: false,
    },
    {
      label: "SSH without a mouse witness in capture mode",
      route: "ssh" as const,
      capabilities: {},
      mouseCapture: "capture" as const,
      expected: false,
    },
    {
      label: "tmux with a matching mouse witness in auto mode",
      route: "tmux" as const,
      capabilities: { mouse: true, route: "tmux" as const },
      mouseCapture: "auto" as const,
      expected: true,
    },
    {
      label: "SSH with a matching mouse witness in capture mode",
      route: "ssh" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "capture" as const,
      expected: true,
    },
    {
      label: "tmux with a mismatched mouse witness",
      route: "tmux" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "capture" as const,
      expected: false,
    },
    {
      label: "SSH in passthrough mode despite a positive witness",
      route: "ssh" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "passthrough" as const,
      expected: false,
    },
  ])(
    "derives facade mouse style from the validated $label",
    ({ route: routeHint, capabilities, mouseCapture, expected }) => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          capabilities,
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          route: routeHint,
          term: "xterm-256color",
          mouseCapture,
        },
        mouseCapture,
      });

      expect(runtime.selection.modes.mouse).toBe(expected);
      expect(runtime.app.styleEnvironment.mouse).toBe(expected);
      runtime.app.dispose();
    },
  );

  it("rejects a mouse style override when route negotiation denies capture", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          route: "tmux",
          term: "xterm-256color",
        },
        mouseCapture: "capture",
        styleEnvironment: { mouse: true },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "SYTUI_APP_INVALID_STATE",
        received: "mouse=true requires negotiated terminal mouse capture",
      }),
    );
  });

  it.each([
    {
      label: "direct route with automatic capture",
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "auto" as const,
    },
    {
      label: "direct route with requested capture",
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "capture" as const,
    },
    {
      label: "tmux route with matching witness",
      environment: {
        capabilities: { mouse: true, route: "tmux" as const },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        route: "tmux" as const,
        term: "xterm-256color",
      },
      mouseCapture: "auto" as const,
    },
    {
      label: "SSH route with matching witness",
      environment: {
        capabilities: { mouse: true, route: "ssh" as const },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        route: "ssh" as const,
        term: "xterm-256color",
      },
      mouseCapture: "capture" as const,
    },
    {
      label: "ConPTY route with matching witness",
      environment: {
        capabilities: { mouse: true },
        conptyBuild: { major: 10, minor: 0, build: 17_763 },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "win32",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "capture" as const,
    },
  ])(
    "rejects a false style override for host-owned capture on $label",
    ({ environment, mouseCapture }) => {
      expect(() =>
        createNodeTerminalApp({
          ...factoryOptions(new FactoryInput(), new FactoryOutput()),
          environment,
          mouseCapture,
          styleEnvironment: { mouse: false },
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "SYTUI_APP_INVALID_STATE",
          received: "mouse=false cannot override negotiated terminal mouse capture",
        }),
      );
    },
  );

  it("accepts an explicit false style override when passthrough owns the route", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "passthrough",
      styleEnvironment: { mouse: false },
    });

    expect(runtime.selection.modes.mouse).toBe(false);
    expect(runtime.app.styleEnvironment.mouse).toBe(false);
    runtime.app.dispose();
  });

  it("restores terminal selection passthrough without acquiring mouse mode", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "passthrough",
    });

    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.selection.modes.mouse).toBe(false);
    expect(runtime.session.snapshot.mode.leases).not.toContainEqual(
      expect.objectContaining({ mode: "mouse" }),
    );
    const openedBytes = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(openedBytes).not.toContain("\u001b[?1002h");
    expect(openedBytes).not.toContain("\u001b[?1006h");

    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
    const closedBytes = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(closedBytes).not.toContain("\u001b[?1002l");
    expect(closedBytes).not.toContain("\u001b[?1006l");
  });

  it("emits mouse restoration bytes only for a negotiated capture lease", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "capture",
    });

    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.selection.modes.mouse).toBe(true);
    const openedBytes = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(openedBytes).toContain("\u001b[?1002h\u001b[?1006h");

    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
    const closedBytes = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(closedBytes).toContain("\u001b[?1006l\u001b[?1002l");
  });

  it("collects TERM for an interactive POSIX route", () => {
    withProcessEnvironment({ term: "xterm-256color" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
        },
      });

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.selection.profile).toEqual({
        kind: "terminfo",
        name: "xterm-256color",
      });
      runtime.app.dispose();
    });
  });

  it("collects TTY facts from the default stdio streams", () => {
    withProcessEnvironment({ term: "xterm-256color" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          platform: "linux",
          rawModeAvailable: true,
        },
      });

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.selection.modes).toEqual({
        alternateScreen: true,
        bracketedPaste: true,
        cursor: true,
        mouse: true,
      });
      runtime.app.dispose();
    });

    withProcessEnvironment({ term: "xterm-256color" }, () => {
      const output = new FactoryOutput();
      output.isTTY = false;
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), output),
        environment: {
          platform: "linux",
          rawModeAvailable: true,
        },
      });

      expect(runtime.selection.kind).toBe("plain");
      expect(runtime.selection.modes).toEqual({
        alternateScreen: false,
        bracketedPaste: false,
        cursor: false,
        mouse: false,
      });
      runtime.app.dispose();
    });
  });

  it("keeps a proxied redirected stream on the plain route", () => {
    const input = new FactoryInput();
    const target = new FactoryOutput();
    target.isTTY = false;
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown =>
        Reflect.get(value, property, receiver) as unknown,
    });
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "plain",
      rawMode: false,
      modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
    });
    runtime.app.dispose();
  });

  it.skipIf(process.platform === "win32")(
    "owns controlling-terminal resize through a proxied stdout and TTY stdin",
    async () => {
      const input = new FactoryInput();
      const target = new FactoryOutput();
      target.isTTY = false;
      const output = new Proxy(target, {
        get: (value, property, receiver): unknown =>
          Reflect.get(value, property, receiver) as unknown,
      });
      const listenersBefore = process.listeners("SIGWINCH");
      const runtime = createNodeTerminalApp({
        ...factoryOptions(input, output),
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: false,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      });

      try {
        await expect(runtime.app.start()).resolves.toMatchObject({ state: "active" });
        const listenersAfter = process.listeners("SIGWINCH");
        expect(listenersAfter).toHaveLength(listenersBefore.length + 1);
        const resizeListener = requireAddedResizeListener(listenersBefore);

        const resizeRead = runtime.host.read();
        input.columns = 123;
        input.rows = 37;
        resizeListener();
        await expect(resizeRead).resolves.toMatchObject({
          events: [{ type: "resize", columns: 123, rows: 37, routeGeneration: "1" }],
          outcome: "events",
        });
      } finally {
        await runtime.app.close();
      }

      expect(process.listeners("SIGWINCH")).toEqual(listenersBefore);
    },
  );

  it("keeps a supported ConPTY route aligned with its adapter", async () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        conptyBuild: { major: 10, minor: 0, build: 17_763 },
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "win32",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection.kind).toBe("conpty");
    expect(runtime.adapter).toBe(CONPTY_ADAPTER);
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.host.snapshot.acceptedRoute?.kind).toBe("conpty");
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("seeds the interaction viewport from validated output dimensions", () => {
    const output = new FactoryOutput();
    output.columns = 132;
    output.rows = 44;
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), output),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.interaction.snapshot.viewport).toEqual({ columns: 132, rows: 44 });
    runtime.app.dispose();
  });

  it("prefers an explicit trusted viewport over proxied output dimensions", () => {
    const target = new FactoryOutput();
    target.columns = 132;
    target.rows = 44;
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown =>
        Reflect.get(value, property, receiver) as unknown,
    });
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), output),
      dimensions: { columns: 96, rows: 28 },
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.interaction.snapshot.viewport).toEqual({ columns: 96, rows: 28 });
    expect(runtime.stdio?.handle).toMatchObject({ dimensions: { columns: 96, rows: 28 } });
    runtime.app.dispose();
  });

  it("opens, reads, writes, and closes with injected stdio streams", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection.kind).toBe("posix-tty");
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.stdio?.modes).toBe(runtime.session.modes);
    expect(runtime.host.snapshot.session.mode.leases.map(({ mode }) => mode)).toEqual([
      "alternate-screen",
      "cursor",
      "mouse",
      "bracketed-paste",
      "raw",
    ]);
    const modeBytesBeforeSuspend = output.bytes.length;
    await expect(runtime.session.suspend()).resolves.toMatchObject({ errors: [] });
    expect(input.isRaw).toBe(false);
    await expect(runtime.session.resume()).resolves.toMatchObject({ errors: [] });
    expect(input.isRaw).toBe(true);
    expect(output.bytes.length).toBeGreaterThan(modeBytesBeforeSuspend);
    const pendingRead = runtime.host.read();
    input.emit("data", "a");
    await expect(pendingRead).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    await expect(runtime.host.write(transaction(runtime))).resolves.toMatchObject({
      session: { outcome: "completed" },
    });
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(runtime.host.snapshot.session.mode.leases).toEqual([]);
    expect(input.isRaw).toBe(false);
    expect(output.bytes.length).toBeGreaterThan(0);
  });

  it("does not claim a raw mode lease when raw input is explicitly disabled", async () => {
    const input = new FactoryInput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      rawMode: false,
    });

    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.stdio?.modes).toBe(runtime.session.modes);
    expect(runtime.host.snapshot.session.mode.leases.map(({ mode }) => mode)).toEqual([
      "alternate-screen",
      "cursor",
      "mouse",
      "bracketed-paste",
    ]);
    expect(input.isRaw).toBe(false);
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("keeps malformed raw-mode overrides from claiming a session lease", async () => {
    const input = new FactoryInput();
    const options = {
      ...factoryOptions(input, new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    };
    Reflect.set(options, "rawMode", "false");

    const runtime = createNodeTerminalApp(options);

    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.stdio?.modes).toBe(runtime.session.modes);
    expect(runtime.host.snapshot.session.mode.leases.map(({ mode }) => mode)).toEqual([
      "alternate-screen",
      "cursor",
      "mouse",
      "bracketed-paste",
    ]);
    expect(runtime.host.snapshot.session.mode.leases).not.toContainEqual(
      expect.objectContaining({ mode: "raw" }),
    );
    expect(input.isRaw).toBe(false);
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("opens, writes, and closes an ownership-bound advanced assembly", async () => {
    const injected = advancedInputs();
    const runtime = createNodeTerminalApp(advancedOptions(injected.assembly));

    expect(runtime.session.writer).toBe(injected.assembly.writer);
    expect(runtime.probes.ledger).toBe(injected.assembly.capabilities);
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    await expect(runtime.host.write(transaction(runtime))).resolves.toMatchObject({
      session: { outcome: "completed" },
    });
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("accepts a conservative ConPTY advanced selection", () => {
    const injected = advancedInputs();
    const conptyRoute: RouteEvidence = {
      ...route(),
      topology: [
        {
          kind: "conpty",
          name: "declared-pseudoconsole",
          version: "0.1",
          configurationHash: HASH,
        },
      ],
    };
    const assembly: NodeTerminalAppAdvancedAssembly = {
      ...injected.assembly,
      adapter: CONPTY_ADAPTER,
      profile: { kind: "ansi" },
      routeConfiguration: {
        kind: "conpty",
        adapterVersion: "0.1",
        configurationRevision: "0.1",
        route: conptyRoute,
        profile: { kind: "conpty-ansi-vt", revision: "0.1" },
        build: { major: 10, minor: 0, build: 17_763 },
        teardown: { kind: "close-pseudoconsole-handle", revision: "0.1" },
      },
      selection: {
        kind: "conpty",
        adapter: CONPTY_ADAPTER,
        profile: { kind: "ansi" },
        rawMode: true,
        modes: { alternateScreen: false, bracketedPaste: false, cursor: true, mouse: false },
      },
    };

    const runtime = createNodeTerminalApp(advancedOptions(assembly));
    expect(runtime.selection).toMatchObject({
      kind: "conpty",
      profile: { kind: "ansi" },
      modes: { alternateScreen: false, bracketedPaste: false, cursor: true, mouse: false },
    });
    runtime.app.dispose();
  });

  it("rejects an advanced writer that is not owned by its session", () => {
    const injected = advancedInputs();
    const assembly = { ...injected.assembly, writer: new SerializedWriter(emptySink()) };

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects an advanced probe broker that uses another capability ledger", () => {
    const injected = advancedInputs();
    const alternateCapabilities = new CapabilityLedger({
      route: route().routeId,
      routeGeneration: route().routeGeneration,
    });
    const assembly = {
      ...injected.assembly,
      probes: alternateProbe(alternateCapabilities),
    };

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects an advanced route profile that disagrees with its selection", () => {
    const injected = advancedInputs();
    const assembly = {
      ...injected.assembly,
      selection: {
        ...injected.assembly.selection,
        profile: { kind: "terminfo" as const, name: "screen-256color" },
      },
    };

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects an advanced selection that replaces its adapter identity", () => {
    const injected = advancedInputs();
    const assembly = {
      ...injected.assembly,
      selection: {
        ...injected.assembly.selection,
        adapter: { ...POSIX_TTY_ADAPTER },
      },
    };

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects an advanced assembly with an invalid handle before mounting it", () => {
    const injected = advancedInputs();
    const assembly = {
      ...injected.assembly,
    };
    Reflect.set(assembly, "handle", null);

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects advanced assembly mixed with factory-owned environment", () => {
    const injected = advancedInputs();

    expect(() =>
      createNodeTerminalApp({
        ...advancedOptions(injected.assembly),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
    void injected.host.close();
  });

  it("rejects standalone low-level overrides instead of mixing assemblies", () => {
    const injected = inputs();
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        host: injected.host,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "SYTUI_APP_INVALID_STATE",
      }),
    );
    void injected.host.close();
  });

  it("keeps dumb and non-TTY environments control-free while NO_COLOR stays interactive", () => {
    const cases = [
      {
        environment: { term: "dumb" },
        expectedKind: "plain",
        expectedModes: {
          alternateScreen: false,
          bracketedPaste: false,
          cursor: false,
          mouse: false,
        },
        expectedProfile: { kind: "plain" },
        expectedRawMode: false,
        outputIsTTY: true,
      },
      {
        environment: { noColor: "1", term: "xterm-256color" },
        expectedKind: "posix-tty",
        expectedModes: {
          alternateScreen: true,
          bracketedPaste: true,
          cursor: true,
          mouse: true,
        },
        expectedProfile: { kind: "terminfo", noColor: true },
        expectedRawMode: true,
        outputIsTTY: true,
      },
      {
        environment: { term: "xterm-256color" },
        expectedKind: "plain",
        expectedModes: {
          alternateScreen: false,
          bracketedPaste: false,
          cursor: false,
          mouse: false,
        },
        expectedProfile: { kind: "plain" },
        expectedRawMode: false,
        outputIsTTY: false,
      },
    ] as const;

    for (const testCase of cases) {
      withProcessEnvironment(testCase.environment, () => {
        const runtime = createNodeTerminalApp({
          ...factoryOptions(new FactoryInput(), new FactoryOutput()),
          environment: {
            inputIsTTY: true,
            outputIsTTY: testCase.outputIsTTY,
            platform: "linux",
            rawModeAvailable: true,
          },
        });

        expect(runtime.selection.kind).toBe(testCase.expectedKind);
        expect(runtime.selection.rawMode).toBe(testCase.expectedRawMode);
        expect(runtime.selection.modes).toEqual(testCase.expectedModes);
        expect(runtime.selection.profile).toMatchObject(testCase.expectedProfile);
        runtime.app.dispose();
      });
    }
  });

  it("does not infer an interactive input route from a TTY output", () => {
    const input = new FactoryInput();
    Object.defineProperty(input, "isTTY", { configurable: true, value: undefined });
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, new FactoryOutput()),
      environment: {
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection.kind).toBe("plain");
    expect(runtime.selection.rawMode).toBe(false);
    runtime.app.dispose();
  });

  it("does not claim raw mode when an injected TTY lacks a raw-mode setter", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new NoRawInput(), new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "plain",
      rawMode: false,
      modes: {
        alternateScreen: false,
        bracketedPaste: false,
        cursor: false,
        mouse: false,
      },
      profile: { kind: "plain" },
    });
    runtime.app.dispose();
  });

  it("falls back to a plain route when TTY probing throws", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new ThrowingTTYInput(), new FactoryOutput()),
      environment: {
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "plain",
      rawMode: false,
      profile: { kind: "plain" },
    });
    runtime.app.dispose();
  });

  it("fails closed for malformed environment TTY hints", () => {
    const options = {
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    };
    Reflect.set(options.environment, "inputIsTTY", null);

    const runtime = createNodeTerminalApp(options);

    expect(runtime.selection).toMatchObject({ kind: "plain", rawMode: false });
    runtime.app.dispose();
  });

  it("lets explicit environment values override ambient TERM and NO_COLOR", () => {
    withProcessEnvironment({ noColor: "1", term: "dumb" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "screen-256color",
        },
      });

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.selection.profile).toEqual({
        kind: "terminfo",
        name: "screen-256color",
      });
      runtime.app.dispose();
    });
  });

  it("treats an empty ambient NO_COLOR value as unset", () => {
    withProcessEnvironment({ noColor: "", term: "xterm-256color" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
        },
      });

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.selection.profile).toEqual({
        kind: "terminfo",
        name: "xterm-256color",
      });
      runtime.app.dispose();
    });
  });

  it("forwards merged host style defaults to direct Node app sources", async () => {
    let seen: Readonly<StyleEnvironment> | undefined;
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const base = factoryOptions(input, output);
    const runtime = createNodeTerminalApp({
      ...base,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "screen-256color",
      },
      styleEnvironment: { colorScheme: "light", reducedMotion: true },
      source: {
        ...base.source,
        render: (_state: string, context?: TerminalAppSourceRenderContext): string => {
          seen = context?.styleEnvironment;
          return "root";
        },
      },
    });

    await runtime.app.start();

    expect(seen).toEqual({
      ascii: false,
      colorDepth: "ansi256",
      colorScheme: "light",
      mouse: false,
      noColor: false,
      reducedMotion: true,
    });
    expect(runtime.app.styleEnvironment).toBe(seen);
    await runtime.app.close();
  });

  it.each([
    {
      label: "redirected output",
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
    {
      label: "a no-color terminal",
      environment: {
        inputIsTTY: true,
        noColor: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
    {
      label: "TERM=dumb",
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "dumb",
      },
    },
  ])("defaults semantic glyphs to ASCII for $label", ({ environment }) => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment,
    });

    expect(runtime.app.styleEnvironment).toMatchObject({ ascii: true });
    runtime.app.dispose();
  });

  it("keeps source-authored Unicode independent from the conservative ASCII policy", async () => {
    const authored = "authored ▸";
    let rendered: string | undefined;
    const base = factoryOptions(new FactoryInput(), new FactoryOutput());
    const runtime = createNodeTerminalApp({
      ...base,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      renderRoot: (root: string) => {
        rendered = root;
        return frame();
      },
      source: {
        ...base.source,
        render: () => authored,
      },
    });

    await runtime.app.start();

    expect(runtime.app.styleEnvironment).toMatchObject({ ascii: true, noColor: true });
    expect(rendered).toBe(authored);
    await runtime.app.close();
  });

  it("rejects style overrides that claim capabilities absent from the Node route", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: false,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        styleEnvironment: { mouse: true },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it.each([
    {
      label: "redirected output",
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
    {
      label: "a no-color terminal",
      environment: {
        inputIsTTY: true,
        noColor: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
    {
      label: "TERM=dumb",
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "dumb",
      },
    },
  ])("rejects ASCII opt-outs for $label", ({ environment }) => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment,
        styleEnvironment: { ascii: false },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it("keeps a plain fallback from accepting an interactive encoder profile", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "dumb",
        },
        profile: { kind: "ansi" },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it("does not let a NO_COLOR route re-enable color", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          noColor: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        profile: { kind: "ansi" },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it("rejects advanced POSIX modes that the declared terminal profile cannot prove", () => {
    const injected = advancedInputs();
    const assembly = withUnsupportedPosixProfile(injected.assembly);

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
    void injected.host.close();
  });

  it("wraps a validated source and injected lifecycle inputs", () => {
    const injected = inputs();
    const options: TerminalAppFactoryOptions<string, string> = {
      host: injected.host,
      interaction: interaction(),
      profile: { kind: "plain" },
      resourceProfile: resource(),
      session: injected.session,
      source: {
        getSnapshot: () => "root",
        render: (state) => state,
        subscribe: () => () => undefined,
      },
      renderRoot: () => frame(),
    };

    const app = createTerminalApp(options);

    expect(app).toBeInstanceOf(TerminalAppFacade);
    app.dispose();
  });

  it("refuses a host that has already opened", async () => {
    const injected = inputs();
    await injected.host.open();
    const options = {
      host: injected.host,
      interaction: interaction(),
      profile: { kind: "plain" as const },
      resourceProfile: resource(),
      session: injected.session,
      source: {
        getSnapshot: () => "root",
        render: (state: string) => state,
        subscribe: () => () => undefined,
      },
      renderRoot: () => frame(),
    } satisfies TerminalAppFactoryOptions<string, string>;

    expect(() => createTerminalApp(options)).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
    await injected.host.close();
  });
});
