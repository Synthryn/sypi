import { describe, expect, it } from "vitest";

import type { RouteEvidence } from "@sytui/spec";
import {
  CONPTY_ADAPTER,
  POSIX_TTY_ADAPTER,
  type ConptyRouteConfiguration,
  PlatformAdapterError,
  type PlatformAdapterAccepted,
  type PlatformAdapterValidation,
  type PosixTtyRouteConfiguration,
} from "../src/index.ts";

const HASH = "a".repeat(64);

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

  it("sanitizes every public platform error diagnostic", () => {
    const error = new PlatformAdapterError(
      "SYTUI_PLATFORM_CONFIGURATION_INVALID",
      `expected\u0000${"x".repeat(256)}`,
      `received\u001b${"x".repeat(256)}`,
      `remedy\u007f${"x".repeat(256)}`,
    );

    expect(error.expected).toBe("a bounded platform expectation");
    expect(error.received).toBe("an invalid platform diagnostic");
    expect(error.remedy).toBe("supply a valid platform configuration");
    expect(containsTerminalBytes(error)).toBe(false);
  });
});
