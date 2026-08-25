import { describe, expect, test, vi } from "vitest";
import triggerCompactExtension from "../../../site/docs/extend/extension-examples/trigger-compact.ts";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "../src/core/extensions/index.ts";

function createContext(
  tokens: number | null,
  compact = vi.fn<ExtensionContext["compact"]>(),
): ExtensionContext {
  return {
    mode: "print",
    hasUI: false,
    ui: {} as ExtensionContext["ui"],
    cwd: process.cwd(),
    sessionManager: {} as ExtensionContext["sessionManager"],
    modelRegistry: {} as ExtensionContext["modelRegistry"],
    model: undefined,
    isIdle: () => true,
    isProjectTrusted: () => true,
    signal: undefined,
    abort: vi.fn<ExtensionContext["abort"]>(),
    hasPendingMessages: () => false,
    shutdown: vi.fn<ExtensionContext["shutdown"]>(),
    getContextUsage: () => ({
      tokens,
      contextWindow: 200_000,
      percent: tokens === null ? null : tokens / 2000,
    }),
    compact,
    getSystemPrompt: () => "",
    getContextRuntimeSnapshot: () => undefined,
    providerAuth: async () => ({ op: "catalog", providers: [] }),
    oauth: {
      credentials: {
        get: async () => undefined,
        set: async () => {},
        delete: async () => false,
      },
      authorizeDevice: async () => ({ access: "test" }),
      authorizeCode: async () => ({ access: "test" }),
      refreshCode: async () => ({ access: "test" }),
    },
    readScopedSettings: () => undefined,
    updateScopedSettings: (_name, update) => update(undefined),
    safeHttpGet: async () => {
      throw new Error("test network disabled");
    },
    cheapQuery: async () => ({ status: "unavailable", reason: "disabled" }),
  };
}

describe("trigger-compact example extension", () => {
  test("only auto-compacts when context usage crosses the threshold", () => {
    let turnEndHandler:
      | ((event: { type: "turn_end" }, ctx: ExtensionContext | ExtensionCommandContext) => void)
      | undefined;

    const api = {
      on: (
        event: string,
        handler: (event: { type: "turn_end" }, ctx: ExtensionContext) => void,
      ) => {
        if (event === "turn_end") {
          turnEndHandler = handler;
        }
      },
      registerCommand: vi.fn<() => void>(),
    } as unknown as ExtensionAPI;

    triggerCompactExtension(api);
    expect(turnEndHandler).toBeDefined();

    const compact = vi.fn<ExtensionContext["compact"]>();
    const event = { type: "turn_end" } as const;

    turnEndHandler?.(event, createContext(110_000, compact));
    expect(compact).not.toHaveBeenCalled();

    turnEndHandler?.(event, createContext(120_000, compact));
    expect(compact).not.toHaveBeenCalled();

    turnEndHandler?.(event, createContext(95_000, compact));
    expect(compact).not.toHaveBeenCalled();

    turnEndHandler?.(event, createContext(105_000, compact));
    expect(compact).toHaveBeenCalledTimes(1);
  });
});
