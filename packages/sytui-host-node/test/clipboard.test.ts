import { describe, expect, it } from "vitest";

import {
  createNativeClipboardProvider,
  createOsc52ClipboardProvider,
  DEFAULT_OSC52_MAX_BYTES,
  encodeOsc52ClipboardQuery,
  encodeOsc52ClipboardWrite,
  RouteClipboardError,
  type RouteClipboardOperationContext,
} from "../src/index.ts";
import type { RouteEvidence } from "@sytui/spec";

const directRoute: RouteEvidence = Object.freeze({
  routeId: "termux",
  routeGeneration: "7",
  observedAt: "10",
  topology: Object.freeze([
    Object.freeze({
      kind: "terminal" as const,
      name: "termux",
      version: null,
      configurationHash: null,
    }),
  ]),
});

const tmuxRoute: RouteEvidence = Object.freeze({
  routeId: "tmux-termux",
  routeGeneration: "8",
  observedAt: "10",
  topology: Object.freeze([
    Object.freeze({
      kind: "tmux" as const,
      name: "tmux",
      version: "3.4",
      configurationHash: null,
    }),
    Object.freeze({
      kind: "terminal" as const,
      name: "termux",
      version: null,
      configurationHash: null,
    }),
  ]),
});

function context(
  route: RouteEvidence,
  overrides: Partial<RouteClipboardOperationContext> = {},
): RouteClipboardOperationContext {
  return {
    operation: "write-text",
    signal: new AbortController().signal,
    route: { routeId: route.routeId, routeGeneration: route.routeGeneration },
    privacy: "public",
    userGesture: true,
    ...overrides,
  };
}

function bytes(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}

describe("route-scoped clipboard encoding", () => {
  it("uses a direct BEL-terminated OSC 52 sequence on Termux routes", () => {
    expect(bytes(encodeOsc52ClipboardWrite(directRoute, "Hello"))).toBe(
      "\u001b]52;c;SGVsbG8=\u0007",
    );
    expect(bytes(encodeOsc52ClipboardQuery(directRoute))).toBe("\u001b]52;c;?\u0007");
  });

  it("wraps OSC 52 for tmux without exposing raw clipboard text", () => {
    const encoded = bytes(encodeOsc52ClipboardWrite(tmuxRoute, "Hello"));
    expect(encoded).toBe("\u001bPtmux;\u001b\u001b]52;c;SGVsbG8=\u0007\u001b\\");
    expect(encoded).not.toContain("Hello");
  });

  it("rejects malformed and oversized text before producing terminal bytes", () => {
    expect(() => encodeOsc52ClipboardWrite(directRoute, "\ud800")).toThrow(RouteClipboardError);
    expect(() => encodeOsc52ClipboardWrite(directRoute, "1234", 3)).toThrow(RouteClipboardError);
    expect(DEFAULT_OSC52_MAX_BYTES).toBe(1_048_576);
  });
});

describe("route-scoped clipboard provider", () => {
  it("keeps OSC 52 disabled until an explicit user policy and gesture allow it", () => {
    const writes: Uint8Array[] = [];
    const provider = createOsc52ClipboardProvider(directRoute, {
      write: (payload) => {
        writes.push(payload);
        return true;
      },
    });

    expect(() => provider.writeText("safe", context(directRoute))).toThrow(
      "SYTUI_CLIPBOARD_PERMISSION_DENIED",
    );
    expect(writes).toHaveLength(0);

    const enabled = createOsc52ClipboardProvider(
      directRoute,
      {
        write: (payload) => {
          writes.push(payload);
          return true;
        },
      },
      { policy: { allowOsc52Write: true } },
    );
    expect(() => enabled.writeText("safe", context(directRoute, { privacy: "private" }))).toThrow(
      "SYTUI_CLIPBOARD_PERMISSION_DENIED",
    );
    expect(enabled.writeText("safe", context(directRoute))).toBe(true);
    expect(() => enabled.writeText("safe", context(directRoute, { userGesture: false }))).toThrow(
      "SYTUI_CLIPBOARD_PERMISSION_DENIED",
    );
    expect(writes).toHaveLength(1);
  });

  it("rejects stale route operations before invoking native or OSC 52 hooks", () => {
    let writes = 0;
    const provider = createNativeClipboardProvider(directRoute, {
      writeText: () => {
        writes += 1;
        return true;
      },
    });
    expect(() =>
      provider.writeText("stale", {
        ...context(directRoute),
        route: { routeId: directRoute.routeId, routeGeneration: "6" },
      }),
    ).toThrow("SYTUI_CLIPBOARD_ROUTE_STALE");
    expect(writes).toBe(0);
  });

  it("requires a direct gesture before reading native clipboard text", () => {
    let reads = 0;
    const provider = createNativeClipboardProvider(directRoute, {
      readText: () => {
        reads += 1;
        return "secret";
      },
    });
    expect(() =>
      provider.readText(context(directRoute, { operation: "read-text", userGesture: false })),
    ).toThrow("SYTUI_CLIPBOARD_PERMISSION_DENIED");
    expect(reads).toBe(0);
  });

  it("rejects operation confusion and malformed contexts before host hooks", () => {
    let reads = 0;
    let writes = 0;
    const provider = createNativeClipboardProvider(directRoute, {
      readText: () => {
        reads += 1;
        return "native";
      },
      writeText: () => {
        writes += 1;
        return true;
      },
    });
    expect(() => provider.readText(context(directRoute))).toThrow(
      "SYTUI_CLIPBOARD_CONTEXT_INVALID",
    );
    expect(() =>
      provider.writeText("native", context(directRoute, { operation: "read-text" })),
    ).toThrow("SYTUI_CLIPBOARD_CONTEXT_INVALID");
    const malformedContext = context(directRoute, { operation: "read-text" });
    Object.defineProperty(malformedContext, "signal", { value: null });
    expect(() => provider.readText(malformedContext)).toThrow("SYTUI_CLIPBOARD_CONTEXT_INVALID");
    expect(reads).toBe(0);
    expect(writes).toBe(0);
  });

  it("snapshots route evidence and topology at provider admission", () => {
    const mutableRoute = {
      routeId: "mutable-terminal",
      routeGeneration: "11",
      observedAt: "12",
      topology: [
        {
          kind: "terminal" as const,
          name: "xterm",
          version: null,
          configurationHash: null,
        },
      ],
    };
    const provider = createNativeClipboardProvider(mutableRoute, { readText: () => "native" });
    mutableRoute.routeId = "mutated-terminal";
    mutableRoute.routeGeneration = "12";
    mutableRoute.observedAt = "13";
    mutableRoute.topology[0].name = "mutated";

    expect(provider.route).toEqual({
      routeId: "mutable-terminal",
      routeGeneration: "11",
      observedAt: "12",
      topology: [
        {
          kind: "terminal",
          name: "xterm",
          version: null,
          configurationHash: null,
        },
      ],
    });
    expect(Object.isFrozen(provider.route)).toBe(true);
    expect(Object.isFrozen(provider.route.topology)).toBe(true);
    expect(Object.isFrozen(provider.route.topology[0])).toBe(true);
  });

  it("redacts native transport failures", async () => {
    const provider = createNativeClipboardProvider(directRoute, {
      readText: () => {
        throw new Error("password=do-not-leak");
      },
      writeText: () => Promise.reject(new Error("token=do-not-leak")),
    });

    let failure: unknown;
    try {
      provider.readText({ ...context(directRoute), operation: "read-text" });
      throw new Error("expected read failure");
    } catch (error: unknown) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(RouteClipboardError);
    expect(String(failure)).not.toContain("do-not-leak");
    expect(failure).toMatchObject({ redacted: true });

    await expect(provider.writeText("safe", context(directRoute))).rejects.toMatchObject({
      code: "SYTUI_CLIPBOARD_TRANSPORT_FAILED",
      redacted: true,
    });
  });

  it("uses the explicit native hook for reads and writes", () => {
    const writes: string[] = [];
    const provider = createNativeClipboardProvider(directRoute, {
      readText: () => "native",
      writeText: (text) => {
        writes.push(text);
        return true;
      },
    });
    expect(provider.readText({ ...context(directRoute), operation: "read-text" })).toBe("native");
    expect(provider.writeText("native", context(directRoute))).toBe(true);
    expect(writes).toEqual(["native"]);
  });
});
