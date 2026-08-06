/**
 * refreshModels() runs fire-and-forget from the constructor (`void
 * this.refreshModels()`). A rejection that escapes it becomes an unhandled
 * promise rejection, which crashes the process on modern Node. It must be
 * caught and surfaced to the user instead.
 */
import { setKeybindings, type TUI } from "@synthryn/sypi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { ModelRuntime } from "../src/core/model-runtime.ts";
import type { SettingsManager } from "../src/core/settings-manager.ts";
import { ModelSelectorComponent } from "../src/modes/interactive/components/model-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createFakeTui(): TUI {
  return { requestRender: () => {} } as unknown as TUI;
}

/** ModelRuntime stub exposing only what ModelSelectorComponent calls. */
function createRejectingModelRuntime(reason: unknown): ModelRuntime {
  return {
    getAvailableSnapshot: () => [],
    refresh: () => Promise.reject(reason),
    getError: () => undefined,
  } as unknown as ModelRuntime;
}

async function flushMicrotasksAndTimers(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

describe("model selector survives a rejecting refresh", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  let unhandled: unknown[] = [];
  let onUnhandledRejection: (reason: unknown) => void;
  beforeEach(() => {
    unhandled = [];
    onUnhandledRejection = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandledRejection);
  });
  afterEach(() => {
    process.off("unhandledRejection", onUnhandledRejection);
  });

  it("does not leak an unhandled rejection when modelRuntime.refresh() rejects", async () => {
    const modelRuntime = createRejectingModelRuntime(new Error("catalog unreachable"));

    const selector = new ModelSelectorComponent(
      createFakeTui(),
      undefined,
      {} as unknown as SettingsManager,
      modelRuntime,
      () => {},
      () => {},
    );

    await flushMicrotasksAndTimers();

    expect(unhandled).toEqual([]);
    // Also confirm the component itself is still usable after the failure.
    expect(() => selector.render(120)).not.toThrow();
  });

  it("shows the user a refresh-failed message instead of dying silently", async () => {
    const modelRuntime = createRejectingModelRuntime(new Error("catalog unreachable"));

    const selector = new ModelSelectorComponent(
      createFakeTui(),
      undefined,
      {} as unknown as SettingsManager,
      modelRuntime,
      () => {},
      () => {},
    );

    await flushMicrotasksAndTimers();

    const rendered = stripAnsi(selector.render(120).join("\n"));
    expect(rendered).toContain("model refresh failed: catalog unreachable");
  });

  it("handles a rejection whose reason is not an Error", async () => {
    const modelRuntime = createRejectingModelRuntime("string rejection");

    const selector = new ModelSelectorComponent(
      createFakeTui(),
      undefined,
      {} as unknown as SettingsManager,
      modelRuntime,
      () => {},
      () => {},
    );

    await flushMicrotasksAndTimers();

    expect(unhandled).toEqual([]);
    const rendered = stripAnsi(selector.render(120).join("\n"));
    expect(rendered).toContain("model refresh failed: string rejection");
  });
});
