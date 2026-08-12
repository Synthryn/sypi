import { afterEach, describe, expect, test, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

class ProcessExit extends Error {
  readonly code: number | undefined;

  constructor(code: number | undefined) {
    super(`process.exit(${code ?? ""})`);
    this.code = code;
  }
}

function stubProcessExit(): void {
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new ProcessExit(typeof code === "number" ? code : undefined);
  });
}

function createShutdownRecorder() {
  const calls: string[] = [];
  return {
    calls,
    fakeThis: {
      isShuttingDown: false,
      themeController: {
        disableAutoSync: () => {
          calls.push("theme");
        },
      },
      ui: {
        terminal: {
          drainInput: async () => {
            calls.push("drain");
          },
        },
      },
      stop: () => {
        calls.push("stop");
      },
      runtimeHost: {
        dispose: async () => {
          calls.push("dispose");
        },
      },
      herdrReporter: {
        dispose: async () => {
          calls.push("herdr");
        },
      },
      finishPerformanceProfile: async () => {
        calls.push("profile");
      },
      sessionManager: { isPersisted: () => false },
    },
  };
}

type ShutdownRecorderThis = ReturnType<typeof createShutdownRecorder>["fakeThis"];

const shutdownMethod = Reflect.get(InteractiveMode.prototype, "shutdown") as (
  this: ShutdownRecorderThis,
  options?: { fromSignal?: boolean },
) => Promise<void>;

describe("InteractiveMode shutdown", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("interactive exit stops the TUI before emitting shutdown events", async () => {
    stubProcessExit();
    const { calls, fakeThis } = createShutdownRecorder();

    await expect(shutdownMethod.call(fakeThis)).rejects.toBeInstanceOf(ProcessExit);

    expect(calls).toEqual(["theme", "drain", "profile", "stop", "dispose", "herdr"]);
  });

  test("signal exit emits shutdown events before touching the terminal", async () => {
    stubProcessExit();
    const { calls, fakeThis } = createShutdownRecorder();

    await expect(shutdownMethod.call(fakeThis, { fromSignal: true })).rejects.toBeInstanceOf(
      ProcessExit,
    );

    expect(calls).toEqual(["dispose", "herdr", "theme", "drain", "profile", "stop"]);
  });

  test("a shutdown requested during compaction runs when compaction ends", async () => {
    const shutdown = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const checkShutdownRequested = Reflect.get(
      InteractiveMode.prototype,
      "checkShutdownRequested",
    ) as (this: unknown) => Promise<void>;

    const fakeThis = {
      isInitialized: true,
      shutdownRequested: true,
      shutdown,
      checkShutdownRequested: async (): Promise<void> => {
        await checkShutdownRequested.call(fakeThis);
      },
      autoCompactionEscapeHandler: undefined as (() => void) | undefined,
      defaultEditor: {},
      chatContainer: { clear: vi.fn<() => void>() },
      addMessageToChat: vi.fn<(message: unknown) => void>(),
      showError: vi.fn<(message: string) => void>(),
      showStatus: vi.fn<(message: string) => void>(),
      clearStatusIndicator: vi.fn<() => void>(),
      flushCompactionQueue: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      herdrReporter: { setAgentActive: vi.fn<(active: boolean) => void>() },
      session: { isIdle: true },
      settingsManager: { getShowTerminalProgress: () => false },
      ui: {
        requestRender: vi.fn<() => void>(),
        terminal: { setProgress: vi.fn<(value: boolean) => void>() },
      },
    };

    const handleEvent = Reflect.get(InteractiveMode.prototype, "handleEvent") as (
      this: typeof fakeThis,
      event: {
        type: "compaction_end";
        reason: "manual" | "threshold" | "overflow";
        result: { tokensBefore: number; summary: string } | undefined;
        aborted: boolean;
        willRetry: boolean;
      },
    ) => Promise<void>;

    await handleEvent.call(fakeThis, {
      type: "compaction_end",
      reason: "manual",
      result: undefined,
      aborted: true,
      willRetry: false,
    });

    expect(shutdown).toHaveBeenCalledTimes(1);
  });
});
