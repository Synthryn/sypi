import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type StartupFixture = {
  init: () => Promise<void>;
  session: {
    modelRuntime: {
      refresh: () => Promise<void>;
      getError: () => undefined;
    };
    prompt: (text: string, options?: unknown) => Promise<void>;
  };
  options: {
    migratedProviders?: string[];
    modelFallbackMessage?: string;
    initialMessage?: string;
    initialImages?: unknown;
    initialMessages?: string[];
  };
  checkTmuxKeyboardSetup: () => Promise<undefined>;
  startPerformanceProfile: () => Promise<void>;
  showWarning: (message: string) => void;
  showError: (message: string) => void;
  maybeWarnAboutAnthropicSubscriptionAuth: () => Promise<void>;
  getUserInput: () => Promise<string>;
};

// oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
const runInteractiveMode = InteractiveMode.prototype.run as unknown as (
  this: StartupFixture,
) => Promise<void>;
const interactiveModeSource = readFileSync(
  fileURLToPath(new URL("../src/modes/interactive/interactive-mode.ts", import.meta.url)),
  "utf8",
);

describe("startup update check", () => {
  it("has no third-party target while update checking is disabled", () => {
    expect(
      existsSync(fileURLToPath(new URL("../src/utils/version-check.ts", import.meta.url))),
    ).toBe(false);
    expect(interactiveModeSource).not.toContain("https://pi.dev/api/latest-version");
    expect(interactiveModeSource).not.toContain("checkForNewPiVersion");
  });

  it("makes no request or output during startup", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const fixture: StartupFixture = {
      init: vi.fn<() => Promise<void>>(async () => {}),
      session: {
        modelRuntime: {
          refresh: vi.fn<() => Promise<void>>(async () => {}),
          getError: vi.fn<() => undefined>(() => undefined),
        },
        prompt: vi.fn<(text: string, options?: unknown) => Promise<void>>(async () => {}),
      },
      options: {},
      checkTmuxKeyboardSetup: vi.fn<() => Promise<undefined>>(async () => undefined),
      startPerformanceProfile: vi.fn<() => Promise<void>>(async () => {}),
      showWarning: vi.fn<(message: string) => void>(),
      showError: vi.fn<(message: string) => void>(),
      maybeWarnAboutAnthropicSubscriptionAuth: vi.fn<() => Promise<void>>(async () => {}),
      getUserInput: vi.fn<() => Promise<string>>(async () => {
        throw new Error("stop startup");
      }),
    };

    try {
      await expect(runInteractiveMode.call(fixture)).rejects.toThrow("stop startup");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
