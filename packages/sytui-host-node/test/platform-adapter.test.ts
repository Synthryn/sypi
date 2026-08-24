import { describe, expect, it } from "vitest";

import type { RouteEvidence, RouteHop } from "@sytui/spec";
import {
  CONPTY_ADAPTER,
  PLAIN_ADAPTER,
  POSIX_TTY_ADAPTER,
  type ConptyRouteConfiguration,
  type PlatformAdapter,
  PlatformAdapterError,
  type PlatformAdapterAccepted,
  type PlatformAdapterValidation,
  type PlainRouteConfiguration,
  type PosixTtyRouteConfiguration,
} from "../src/index.ts";
import { createPlatformRouteEvidence, selectPlatformProfile } from "../src/platform-adapter.ts";

const HASH = "a".repeat(64);

const ROUTE_CAPABILITY_DECLARATIONS = [
  {
    route: "direct",
    term: "xterm-256color",
    modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
  },
  {
    route: "tmux",
    term: "xterm-256color",
    modes: { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false },
  },
  {
    route: "ssh",
    term: "xterm-256color",
    modes: { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false },
  },
  {
    route: "pipe",
    term: "xterm-256color",
    modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
  },
] as const;

function route(kind: "conpty" | "terminal" = "terminal"): RouteEvidence {
  return {
    routeId: "route-1",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind,
        name: kind === "conpty" ? "declared-pseudoconsole" : "declared-terminal",
        version: "0.1",
        configurationHash: HASH,
      },
    ],
  };
}

function posixConfiguration(): PosixTtyRouteConfiguration {
  return {
    kind: "posix-tty",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: route(),
    profile: {
      kind: "posix-tty",
      revision: "0.1",
      terminfoProfile: "xterm-256color",
    },
  };
}

function conptyConfiguration(): ConptyRouteConfiguration {
  return {
    kind: "conpty",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: route("conpty"),
    profile: { kind: "conpty-ansi-vt", revision: "0.1" },
    build: { major: 10, minor: 0, build: 17_763 },
    teardown: { kind: "close-pseudoconsole-handle", revision: "0.1" },
  };
}

function plainConfiguration(): PlainRouteConfiguration {
  return {
    kind: "plain",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: route(),
    profile: { kind: "plain", revision: "0.1" },
  };
}

function accepted(validation: PlatformAdapterValidation): PlatformAdapterAccepted {
  if (validation.outcome === "refused") {
    throw new Error(`unexpected adapter refusal: ${validation.error.code}`);
  }
  return validation.value;
}

function refused(validation: PlatformAdapterValidation): PlatformAdapterError {
  if (validation.outcome === "accepted") {
    throw new Error(`unexpected adapter acceptance: ${validation.value.kind}`);
  }
  return validation.error;
}

function publicErrorDiagnostics(error: PlatformAdapterError): readonly string[] {
  return [error.message, error.expected, error.received, error.remedy];
}

interface ProxyTrapCounter {
  count: number;
}

function transparentProxy<Value extends object>(value: Value, counter: ProxyTrapCounter): Value {
  return new Proxy(value, {
    get(target, property, receiver) {
      counter.count += 1;
      return Reflect.get(target, property, receiver);
    },
    getOwnPropertyDescriptor(target, property) {
      counter.count += 1;
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
    getPrototypeOf(target) {
      counter.count += 1;
      return Reflect.getPrototypeOf(target);
    },
    ownKeys(target) {
      counter.count += 1;
      return Reflect.ownKeys(target);
    },
  });
}

function nullPrototypeRecord(value: object): Readonly<Record<string, unknown>> {
  const target: unknown = Object.create(null);
  if (!isUnknownRecord(target)) {
    throw new Error("null-prototype record allocation failed");
  }
  return Object.assign(target, value);
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstRouteHop(value: RouteEvidence): RouteHop {
  const hop = value.topology[0];
  if (hop === undefined) throw new Error("expected fixture route hop");
  return hop;
}

function containsTerminalBytes(value: unknown): boolean {
  if (value instanceof Uint8Array) return true;
  if (typeof value === "string") {
    for (let index = 0; index < value.length; index += 1) {
      const codeUnit = value.charCodeAt(index);
      if (codeUnit <= 0x1f || codeUnit === 0x7f) return true;
    }
    return false;
  }
  if (Array.isArray(value)) return value.some((entry) => containsTerminalBytes(entry));
  if (value === null || typeof value !== "object") return false;
  return Object.values(value).some((entry) => containsTerminalBytes(entry));
}

describe("SyTUI platform adapters", () => {
  it("selects the control-free profile for unsafe or explicitly plain output", () => {
    const base = {
      platform: "linux",
      inputIsTTY: true,
      outputIsTTY: true,
      rawModeAvailable: true,
      noColor: false,
      term: "screen-256color",
    } as const;

    for (const input of [
      { ...base, inputIsTTY: false },
      { ...base, outputIsTTY: false },
      { ...base, term: "dumb" },
      { ...base, term: "DuMb" },
      { ...base, term: "unknown" },
      { ...base, term: "wezterm" },
      { ...base, term: undefined },
    ]) {
      expect(selectPlatformProfile(input)).toEqual({
        kind: "plain",
        adapter: PLAIN_ADAPTER,
        profile: { kind: "plain" },
        rawMode: false,
        modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
      });
    }
  });

  it("keeps an interactive route when NO_COLOR disables styling", () => {
    expect(
      selectPlatformProfile({
        platform: "linux",
        inputIsTTY: true,
        outputIsTTY: true,
        rawModeAvailable: true,
        noColor: true,
        term: "xterm-256color",
      }),
    ).toEqual({
      kind: "posix-tty",
      adapter: POSIX_TTY_ADAPTER,
      profile: { kind: "terminfo", name: "xterm-256color", noColor: true },
      rawMode: true,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    });
    expect(
      selectPlatformProfile({
        platform: "win32",
        inputIsTTY: true,
        outputIsTTY: true,
        rawModeAvailable: true,
        noColor: true,
        conptyBuild: { major: 10, minor: 0, build: 17_763 },
      }).profile,
    ).toEqual({ kind: "ansi", noColor: true });
  });

  it("keeps terminal text selection available when mouse capture is bypassed", () => {
    expect(
      selectPlatformProfile({
        mouseCapture: "passthrough",
        platform: "linux",
        inputIsTTY: true,
        outputIsTTY: true,
        rawModeAvailable: true,
        noColor: true,
        term: "xterm-256color",
      }),
    ).toMatchObject({
      kind: "posix-tty",
      profile: { kind: "terminfo", name: "xterm-256color", noColor: true },
      rawMode: true,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: false },
    });
  });

  it("requires route-scoped capability evidence before capturing mouse reports", () => {
    const base = {
      mouseCapture: "capture" as const,
      platform: "linux",
      inputIsTTY: true,
      outputIsTTY: true,
      rawModeAvailable: true,
      noColor: false,
      route: "tmux" as const,
      term: "xterm-256color",
    };
    expect(selectPlatformProfile(base).modes.mouse).toBe(false);
    expect(
      selectPlatformProfile({
        ...base,
        capabilities: { route: "tmux", mouse: true },
      }).modes.mouse,
    ).toBe(true);
    expect(
      selectPlatformProfile({
        ...base,
        capabilities: { route: "tmux", mouse: false },
      }).modes.mouse,
    ).toBe(false);
  });

  it("selects POSIX using only the injected TERM and never claims xterm by default", () => {
    const selected = selectPlatformProfile({
      platform: "linux",
      inputIsTTY: true,
      outputIsTTY: true,
      rawModeAvailable: true,
      noColor: false,
      term: "xterm-256color",
    });

    expect(selected).toEqual({
      kind: "posix-tty",
      adapter: POSIX_TTY_ADAPTER,
      profile: { kind: "terminfo", name: "xterm-256color" },
      rawMode: true,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    });
    expect(
      selectPlatformProfile({
        platform: "linux",
        inputIsTTY: true,
        outputIsTTY: true,
        rawModeAvailable: true,
        noColor: false,
        term: "vt100",
      }),
    ).toEqual({
      kind: "posix-tty",
      adapter: POSIX_TTY_ADAPTER,
      profile: { kind: "terminfo", name: "vt100" },
      rawMode: true,
      modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
    });
    expect(
      selectPlatformProfile({
        platform: "linux",
        inputIsTTY: true,
        outputIsTTY: true,
        rawModeAvailable: true,
        noColor: false,
        term: "screen-256color",
      }).modes,
    ).toEqual({
      alternateScreen: true,
      bracketedPaste: false,
      cursor: true,
      mouse: false,
    });
    for (const [term, modes] of [
      [
        "tmux-256color",
        { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false },
      ],
      ["screen", { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false }],
    ] as const) {
      expect(
        selectPlatformProfile({
          platform: "linux",
          inputIsTTY: true,
          outputIsTTY: true,
          rawModeAvailable: true,
          noColor: false,
          term,
        }),
      ).toMatchObject({
        kind: "posix-tty",
        profile: { kind: "terminfo", name: term },
        rawMode: true,
        modes,
      });
    }
    expect(
      selectPlatformProfile({
        platform: "linux",
        inputIsTTY: true,
        outputIsTTY: true,
        rawModeAvailable: true,
      }).profile,
    ).toEqual({ kind: "plain" });
  });

  it("keeps an explicit direct route from becoming a TERM-derived peer", () => {
    const selected = selectPlatformProfile({
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      route: "direct",
      term: "screen-256color",
    });

    expect(selected).toMatchObject({
      kind: "posix-tty",
      profile: { kind: "terminfo", name: "screen-256color" },
      rawMode: true,
      modes: { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false },
    });
    expect(selected.route).toBeUndefined();
    expect(firstRouteHop(createPlatformRouteEvidence(selected))).toMatchObject({
      kind: "terminal",
      name: "stdio",
    });
  });

  it("does not claim peer topology from a TERM identity without a route witness", () => {
    for (const term of ["tmux-256color", "screen-256color"] as const) {
      const selected = selectPlatformProfile({
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term,
      });

      expect(selected).toMatchObject({
        kind: "posix-tty",
        profile: { kind: "terminfo", name: term },
        rawMode: true,
        modes: { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false },
      });
      expect(selected.route).toBeUndefined();
      expect(firstRouteHop(createPlatformRouteEvidence(selected))).toMatchObject({
        kind: "terminal",
        name: "stdio",
      });
    }
  });

  it("keeps active route peers on a conservative mode floor", () => {
    const base = {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    } as const;
    const expectedModes = {
      alternateScreen: true,
      bracketedPaste: false,
      cursor: true,
      mouse: false,
    } as const;

    for (const routeHint of ["tmux", "zellij", "ssh"] as const) {
      const selected = selectPlatformProfile({ ...base, route: routeHint });
      expect(selected).toMatchObject({ kind: "posix-tty", route: routeHint, modes: expectedModes });
      expect(createPlatformRouteEvidence(selected).topology[0]).toMatchObject({ kind: routeHint });
    }
    const screen = selectPlatformProfile({ ...base, route: "screen" });
    expect(screen).toMatchObject({ kind: "posix-tty", route: "screen", modes: expectedModes });
    expect(createPlatformRouteEvidence(screen).topology[0]).toMatchObject({ kind: "screen" });

    const pipe = selectPlatformProfile({ ...base, route: "pipe" });
    expect(pipe).toMatchObject({
      kind: "plain",
      route: "pipe",
      rawMode: false,
    });
    expect(createPlatformRouteEvidence(pipe).topology[0]).toMatchObject({
      kind: "terminal",
      name: "pipe",
    });
  });

  it("keeps the declared mode floor aligned with each route profile", () => {
    for (const declaration of ROUTE_CAPABILITY_DECLARATIONS) {
      const selected = selectPlatformProfile({
        inputIsTTY: declaration.route !== "pipe",
        noColor: false,
        outputIsTTY: declaration.route !== "pipe",
        platform: "linux",
        rawModeAvailable: declaration.route !== "pipe",
        route: declaration.route,
        term: declaration.term,
      });

      expect(selected.modes).toEqual(declaration.modes);
      expect(selected.rawMode).toBe(declaration.route !== "pipe");
    }
  });

  it("preserves redirected and TERM=dumb fallbacks despite optimistic route hints", () => {
    const base = {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      capabilities: { bracketedPaste: true, cursor: true, mouse: true },
      term: "xterm-256color",
    } as const;

    for (const input of [
      { ...base, inputIsTTY: false, route: "ssh" as const },
      { ...base, outputIsTTY: false, route: "tmux" as const },
      { ...base, route: "ssh" as const, term: "dumb" },
      { ...base, route: "tmux" as const, term: "DuMb" },
    ]) {
      expect(selectPlatformProfile(input)).toMatchObject({
        kind: "plain",
        route: input.route,
        rawMode: false,
        modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
      });
    }
  });

  it("requires an explicit mode witness before enabling optional controls on a peer route", () => {
    const selected = selectPlatformProfile({
      inputIsTTY: true,
      noColor: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      route: "zellij",
      term: "xterm-256color",
      capabilities: { bracketedPaste: true, mouse: true, route: "zellij" },
    });

    expect(selected).toMatchObject({
      kind: "posix-tty",
      route: "zellij",
      profile: { kind: "terminfo", name: "xterm-256color", noColor: true },
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    });
  });

  it("accepts common multiplexer TERM identities without claiming a direct route", () => {
    const cases = [
      ["tmux", "screen-256color"],
      ["tmux", "xterm-256color"],
      ["screen", "xterm-256color"],
      ["zellij", "screen-256color"],
    ] as const;

    for (const [routeHint, term] of cases) {
      const selected = selectPlatformProfile({
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        route: routeHint,
        term,
      });

      expect(selected).toMatchObject({
        kind: "posix-tty",
        route: routeHint,
        profile: { kind: "terminfo", name: term },
        rawMode: true,
        modes: { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false },
      });
      expect(createPlatformRouteEvidence(selected).topology[0]).toMatchObject({
        kind: routeHint,
      });
    }
  });

  it("fails closed when an SSH or multiplexer route has an unknown TERM family", () => {
    const base = {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "unknown-terminal",
    } as const;

    for (const routeHint of ["ssh", "tmux", "zellij", "screen"] as const) {
      expect(selectPlatformProfile({ ...base, route: routeHint })).toMatchObject({
        kind: "plain",
        route: routeHint,
        rawMode: false,
        modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
      });
    }
  });

  it("does not apply peer mode evidence from another route", () => {
    const selected = selectPlatformProfile({
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      route: "tmux",
      term: "xterm-256color",
      capabilities: { mouse: true, route: "screen" },
    });

    expect(selected.modes.mouse).toBe(false);
    expect(selected.modes.bracketedPaste).toBe(false);
  });

  it("refuses malformed route and mode evidence instead of widening controls", () => {
    const base = {
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    };
    for (const input of [
      { ...base, route: "remote" },
      { ...base, capabilities: { mouse: "yes" } },
      { ...base, capabilities: { mouse: true, extra: true } },
    ]) {
      expect(selectPlatformProfile(input)).toMatchObject({ kind: "plain", rawMode: false });
    }
  });

  it("requires POSIX support evidence and uses ConPTY only for a supported Windows build", () => {
    const base = {
      platform: "linux",
      inputIsTTY: true,
      outputIsTTY: true,
      rawModeAvailable: true,
      term: "ansi",
    } as const;
    expect(selectPlatformProfile({ ...base, rawModeAvailable: false }).kind).toBe("plain");
    expect(selectPlatformProfile({ ...base, platform: "unknown" }).kind).toBe("plain");
    expect(
      selectPlatformProfile({
        ...base,
        platform: "win32",
        conptyBuild: { major: 10, minor: 0, build: 17_763 },
      }),
    ).toEqual({
      kind: "conpty",
      adapter: CONPTY_ADAPTER,
      profile: { kind: "ansi" },
      rawMode: true,
      modes: { alternateScreen: true, bracketedPaste: false, cursor: true, mouse: false },
    });
    expect(
      selectPlatformProfile({
        ...base,
        platform: "win32",
        term: undefined,
        conptyBuild: { major: 10, minor: 0, build: 17_763 },
      }).kind,
    ).toBe("conpty");
    expect(
      selectPlatformProfile({
        ...base,
        platform: "win32",
        conptyBuild: { major: 10, minor: 0, build: 17_762 },
      }).kind,
    ).toBe("plain");
  });

  it("fails closed for malformed runtime terminal evidence", () => {
    const base = {
      platform: "linux",
      inputIsTTY: true,
      outputIsTTY: true,
      rawModeAvailable: true,
      term: "kitty",
    };
    const malformedInputs: readonly unknown[] = [
      { ...base, inputIsTTY: "true" },
      { ...base, outputIsTTY: 1 },
      { ...base, rawModeAvailable: "true" },
      { ...base, noColor: "false" },
      { ...base, term: 7 },
      { ...base, platform: "win32", term: undefined, conptyBuild: null },
      null,
      Object.create(base),
      { ...base, extra: true },
    ];

    for (const input of malformedInputs) {
      expect(() => selectPlatformProfile(input)).not.toThrow();
      expect(selectPlatformProfile(input)).toMatchObject({
        kind: "plain",
        adapter: PLAIN_ADAPTER,
        profile: { kind: "plain" },
        rawMode: false,
        modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
      });
    }
  });

  it("rejects accessor and proxy evidence without reading it", () => {
    const base = {
      platform: "linux",
      inputIsTTY: true,
      outputIsTTY: true,
      rawModeAvailable: true,
      term: "kitty",
    };
    const accessor: Record<string, unknown> = { ...base };
    Object.defineProperty(accessor, "term", {
      configurable: true,
      enumerable: true,
      get: () => "kitty",
    });
    const proxyCounter = { count: 0 };
    const proxy = transparentProxy(base, proxyCounter);

    for (const input of [accessor, proxy]) {
      expect(selectPlatformProfile(input)).toMatchObject({
        kind: "plain",
        adapter: PLAIN_ADAPTER,
        profile: { kind: "plain" },
        rawMode: false,
        modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
      });
    }
    expect(proxyCounter.count).toBe(0);
  });

  it("accepts an explicit versioned POSIX TTY configuration", () => {
    const result = accepted(POSIX_TTY_ADAPTER.validate(posixConfiguration()));

    expect(result).toEqual({
      kind: "posix-tty",
      route: route(),
      profile: {
        kind: "posix-tty",
        revision: "0.1",
        terminfoProfile: "xterm-256color",
      },
      open: {
        kind: "open-posix-tty",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
        profile: {
          kind: "posix-tty",
          revision: "0.1",
          terminfoProfile: "xterm-256color",
        },
      },
      teardown: {
        kind: "close-posix-tty-handle",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
      },
    });
  });

  it("accepts a control-free plain route without claiming POSIX or ConPTY", () => {
    const result = accepted(PLAIN_ADAPTER.validate(plainConfiguration()));

    expect(result).toEqual({
      kind: "plain",
      route: route(),
      profile: { kind: "plain", revision: "0.1" },
      open: {
        kind: "open-plain",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
        profile: { kind: "plain", revision: "0.1" },
      },
      teardown: {
        kind: "close-plain-handle",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
      },
    });
    expect(PLAIN_ADAPTER.validate(posixConfiguration())).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
    expect(PLAIN_ADAPTER.validate(conptyConfiguration())).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
  });

  it("accepts only a declared tested ConPTY build and route", () => {
    const result = accepted(CONPTY_ADAPTER.validate(conptyConfiguration()));

    expect(result.open).toEqual({
      kind: "open-conpty",
      revision: "0.1",
      routeId: "route-1",
      routeGeneration: "1",
      profile: { kind: "conpty-ansi-vt", revision: "0.1" },
      build: { major: 10, minor: 0, build: 17_763 },
    });
    expect(result.teardown).toEqual({
      kind: "close-pseudoconsole-handle",
      revision: "0.1",
      routeId: "route-1",
      routeGeneration: "1",
      build: { major: 10, minor: 0, build: 17_763 },
    });
  });

  it("refuses adapter, version, build, and route mismatches", () => {
    expect(CONPTY_ADAPTER.validate(posixConfiguration())).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
    expect(
      POSIX_TTY_ADAPTER.validate({ ...posixConfiguration(), adapterVersion: "0.2" }),
    ).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_VERSION_UNSUPPORTED" },
    });
    expect(
      CONPTY_ADAPTER.validate({
        ...conptyConfiguration(),
        build: { major: 10, minor: 0, build: 17_762 },
      }),
    ).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_BUILD_UNSUPPORTED" },
    });
    expect(
      CONPTY_ADAPTER.validate({ ...conptyConfiguration(), route: route("terminal") }),
    ).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
  });

  it("does not let plain or POSIX adapters claim a ConPTY route", () => {
    const conptyRoute = route("conpty");

    expect(PLAIN_ADAPTER.validate({ ...plainConfiguration(), route: conptyRoute })).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
    expect(
      POSIX_TTY_ADAPTER.validate({ ...posixConfiguration(), route: conptyRoute }),
    ).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
  });

  it("accepts plain and null-prototype configuration but refuses inherited or accessor data", () => {
    const valid = posixConfiguration();
    const inherited: unknown = Object.create(valid);
    let accessorReads = 0;
    const accessorBacked = { ...valid };
    Object.defineProperty(accessorBacked, "kind", {
      enumerable: true,
      get() {
        accessorReads += 1;
        return "posix-tty";
      },
    });
    const nullPrototype: unknown = Object.assign(Object.create(null), valid);

    expect(POSIX_TTY_ADAPTER.validate(inherited)).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
    expect(POSIX_TTY_ADAPTER.validate(accessorBacked)).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
    expect(accessorReads).toBe(0);
    expect(accepted(POSIX_TTY_ADAPTER.validate(nullPrototype))).toMatchObject({
      kind: "posix-tty",
      route: { routeId: "route-1" },
    });
  });

  it("accepts recursively null-prototype ConPTY records", () => {
    const valid = conptyConfiguration();
    const configuration = nullPrototypeRecord({
      ...valid,
      route: nullPrototypeRecord({
        ...valid.route,
        topology: [nullPrototypeRecord(firstRouteHop(valid.route))],
      }),
      profile: nullPrototypeRecord(valid.profile),
      build: nullPrototypeRecord(valid.build),
      teardown: nullPrototypeRecord(valid.teardown),
    });

    expect(accepted(CONPTY_ADAPTER.validate(configuration))).toMatchObject({
      kind: "conpty",
      route: { routeId: "route-1" },
      open: { build: { major: 10, minor: 0, build: 17_763 } },
    });
  });

  it("refuses proxies at every configuration layer without executing traps", () => {
    const cases: Array<
      Readonly<{
        adapter: PlatformAdapter;
        configuration: unknown;
        counter: ProxyTrapCounter;
        label: string;
      }>
    > = [];
    const addCase = (
      label: string,
      adapter: PlatformAdapter,
      configuration: (counter: ProxyTrapCounter) => unknown,
    ): void => {
      const counter = { count: 0 };
      cases.push({ label, adapter, configuration: configuration(counter), counter });
    };

    addCase("top level", POSIX_TTY_ADAPTER, (counter) =>
      transparentProxy(posixConfiguration(), counter),
    );
    addCase("route", POSIX_TTY_ADAPTER, (counter) => {
      const valid = posixConfiguration();
      return { ...valid, route: transparentProxy(valid.route, counter) };
    });
    addCase("profile", POSIX_TTY_ADAPTER, (counter) => {
      const valid = posixConfiguration();
      return { ...valid, profile: transparentProxy(valid.profile, counter) };
    });
    addCase("topology", POSIX_TTY_ADAPTER, (counter) => {
      const valid = posixConfiguration();
      return {
        ...valid,
        route: { ...valid.route, topology: transparentProxy([...valid.route.topology], counter) },
      };
    });
    addCase("route hop", POSIX_TTY_ADAPTER, (counter) => {
      const valid = posixConfiguration();
      return {
        ...valid,
        route: {
          ...valid.route,
          topology: [transparentProxy(firstRouteHop(valid.route), counter)],
        },
      };
    });
    addCase("build", CONPTY_ADAPTER, (counter) => {
      const valid = conptyConfiguration();
      return { ...valid, build: transparentProxy(valid.build, counter) };
    });
    addCase("teardown", CONPTY_ADAPTER, (counter) => {
      const valid = conptyConfiguration();
      return { ...valid, teardown: transparentProxy(valid.teardown, counter) };
    });

    for (const testCase of cases) {
      expect(testCase.adapter.validate(testCase.configuration), testCase.label).toMatchObject({
        outcome: "refused",
        error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
      });
      expect(testCase.counter.count, testCase.label).toBe(0);
    }
  });

  it("keeps raw terminal bytes and universal close frames outside adapters", () => {
    const posix = accepted(POSIX_TTY_ADAPTER.validate(posixConfiguration()));
    const conpty = accepted(CONPTY_ADAPTER.validate(conptyConfiguration()));

    expect(containsTerminalBytes(posix)).toBe(false);
    expect(containsTerminalBytes(conpty)).toBe(false);
    expect(
      CONPTY_ADAPTER.validate({
        ...conptyConfiguration(),
        closeFrame: "\u001b[?1049l",
      }),
    ).toMatchObject({
      outcome: "refused",
      error: { code: "SYTUI_PLATFORM_CONFIGURATION_INVALID" },
    });
  });

  it("refuses unbounded or control-bearing platform identifiers with generic diagnostics", () => {
    const oversizedVersion = POSIX_TTY_ADAPTER.validate({
      ...posixConfiguration(),
      adapterVersion: `0.${"1".repeat(1024)}`,
    });
    const controlProfile = POSIX_TTY_ADAPTER.validate({
      ...posixConfiguration(),
      profile: {
        ...posixConfiguration().profile,
        terminfoProfile: "xterm\u001b[31m",
      },
    });
    const oversizedBuild = CONPTY_ADAPTER.validate({
      ...conptyConfiguration(),
      build: { major: 10, minor: 0, build: 1_000_000 },
    });

    for (const error of [
      refused(oversizedVersion),
      refused(controlProfile),
      refused(oversizedBuild),
    ]) {
      expect(error.code).toBe("SYTUI_PLATFORM_CONFIGURATION_INVALID");
      expect(error.received.length).toBeLessThanOrEqual(128);
      expect(containsTerminalBytes(error.message)).toBe(false);
    }
  });

  it("uses closed diagnostics for direct and configuration platform errors", () => {
    const secret = "api_key=live-test-secret";
    const error = new PlatformAdapterError(
      "SYTUI_PLATFORM_CONFIGURATION_INVALID",
      "arbitrary expected text",
      "Authorization: Basic dXNlcjpwYXNz",
      "token=live-test-secret",
    );
    const configurationError = refused(
      POSIX_TTY_ADAPTER.validate({
        ...posixConfiguration(),
        profile: { ...posixConfiguration().profile, terminfoProfile: secret },
      }),
    );

    for (const diagnostic of publicErrorDiagnostics(error)) {
      expect(diagnostic).not.toContain("arbitrary expected text");
      expect(diagnostic).not.toContain("Authorization: Basic");
      expect(diagnostic).not.toContain("dXNlcjpwYXNz");
      expect(diagnostic).not.toContain("token=");
      expect(diagnostic).not.toContain("live-test-secret");
    }
    expect(containsTerminalBytes(error)).toBe(false);
    expect(
      [...publicErrorDiagnostics(error), ...publicErrorDiagnostics(configurationError)].join(" "),
    ).not.toContain(secret);
  });
});
