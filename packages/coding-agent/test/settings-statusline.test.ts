import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { beforeEach, describe, expect, it } from "vitest";
import { type RenderContext, type RenderedRegion } from "@synthryn/sypi-tui";
import { createScopedSettingsReader, createScopedSettingsUpdater } from "../src/core/profile.ts";
import {
  effectiveStatuslineOrder,
  moveStatuslineSegment,
  sanitizeStatuslineOrder,
  STATUSLINE_ORDER_IDS,
  toggleStatuslineSegment,
} from "../src/core/tui/statusline/statusline-order.ts";
import { createStatuslineLiveHooks } from "../src/core/tui/statusline/controller.ts";
import { readStatuslineSettings } from "../src/core/tui/statusline/statusline-state.ts";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import {
  SettingsSelectorComponent,
  type SettingsCallbacks,
  type SettingsConfig,
} from "../src/modes/interactive/components/settings-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const noop = (): void => {};

/** Drop ANSI color escapes so row content can be asserted on plain text. */
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const strip = (text: string): string => text.replace(ANSI_ESCAPE, "");

function context(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push({ ...region, column: 0, row: 0 }),
    offset: () => current,
  };
  return current;
}

function config(): SettingsConfig {
  return {
    autoCompact: false,
    showImages: false,
    imageWidthCells: 60,
    autoResizeImages: true,
    blockImages: false,
    enableSkillCommands: true,
    steeringMode: "all",
    followUpMode: "all",
    transport: "auto",
    httpIdleTimeoutMs: 30_000,
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    currentTheme: "dark",
    appearance: "system",
    terminalTheme: "dark",
    availableThemes: ["dark", "light"],
    hideThinkingBlock: false,
    showCacheMissNotices: true,
    collapseChangelog: false,
    enableInstallTelemetry: false,
    treeFilterMode: "default",
    showHardwareCursor: false,
    editorPaddingX: 0,
    outputPad: 0,
    autocompleteMaxVisible: 5,
    quietStartup: false,
    defaultProjectTrust: "ask",
    clearOnShrink: false,
    showTerminalProgress: true,
    warnings: {},
  };
}

function callbacks(): SettingsCallbacks {
  return {
    onProfilesOpen: noop,
    onResetOnboarding: noop,
    onAutoCompactChange: noop,
    onShowImagesChange: noop,
    onImageWidthCellsChange: noop,
    onAutoResizeImagesChange: noop,
    onBlockImagesChange: noop,
    onEnableSkillCommandsChange: noop,
    onSteeringModeChange: noop,
    onFollowUpModeChange: noop,
    onTransportChange: noop,
    onHttpIdleTimeoutMsChange: noop,
    onThinkingLevelChange: noop,
    onThemeChange: noop,
    onAppearanceChange: noop,
    onHideThinkingBlockChange: noop,
    onShowCacheMissNoticesChange: noop,
    onCollapseChangelogChange: noop,
    onEnableInstallTelemetryChange: noop,
    onTreeFilterModeChange: noop,
    onShowHardwareCursorChange: noop,
    onEditorPaddingXChange: noop,
    onOutputPadChange: noop,
    onAutocompleteMaxVisibleChange: noop,
    onQuietStartupChange: noop,
    onDefaultProjectTrustChange: noop,
    onClearOnShrinkChange: noop,
    onShowTerminalProgressChange: noop,
    onWarningsChange: noop,
    onCancel: noop,
  };
}

function fakeStatusline(initialOrder: readonly string[] = []) {
  const writes: string[][] = [];
  let block: Record<string, unknown> =
    initialOrder.length === 0 ? {} : { order: [...initialOrder] };
  const seam: NonNullable<SettingsConfig["statusline"]> = {
    profile: () => "personal",
    order: () => {
      const raw = block["order"];
      return Array.isArray(raw) ? (raw as readonly string[]) : [];
    },
    setOrder: (order) => {
      block = { ...block, order: [...order] };
      writes.push([...order]);
    },
    statuslineSettings: () => readStatuslineSettings(block),
  };
  return { seam, writes, setBlock: (next: Record<string, unknown>) => (block = next) };
}

function openEditor(seam: NonNullable<SettingsConfig["statusline"]>): SettingsSelectorComponent {
  return new SettingsSelectorComponent(
    { ...config(), statusline: seam, settingsDeepLink: "appearance/statusline-order" },
    callbacks(),
  );
}

/** Move the submenu selection to the segment at `index` in canonical order. */
function selectSegment(selector: SettingsSelectorComponent, index: number): void {
  for (let step = 0; step < index; step += 1) selector.handleInput("\u001b[B");
}

describe("statusline order helpers", () => {
  it("treats empty and absent order as the built-in default", () => {
    expect(effectiveStatuslineOrder([])).toEqual(STATUSLINE_ORDER_IDS);
    expect(effectiveStatuslineOrder(undefined)).toEqual(STATUSLINE_ORDER_IDS);
    expect(effectiveStatuslineOrder(["dir", "cost"])).toEqual(["dir", "cost"]);
  });

  it("drops unknown ids from the effective order without reordering the rest", () => {
    expect(effectiveStatuslineOrder(["bogus", "cost", "model", "cost"])).toEqual(["cost", "model"]);
  });

  it("toggles membership: removes listed ids, appends unlisted ones at the end", () => {
    const base = ["model", "context"];
    expect(toggleStatuslineSegment(base, "model")).toEqual(["context"]);
    expect(toggleStatuslineSegment(base, "dir")).toEqual(["model", "context", "dir"]);
  });

  it("moves a listed segment and stays a no-op at the edges", () => {
    const base = [...STATUSLINE_ORDER_IDS];
    // cost (index 10) swaps with cache (index 11) in the canonical order.
    const moved = moveStatuslineSegment(base, "cost", 1);
    expect(moved).toEqual([...base.slice(0, 10), "cache", "cost", ...base.slice(12)]);
    expect(moveStatuslineSegment(base, "blocked", -1)).toEqual(base);
    expect(moveStatuslineSegment(base, "dir", 1)).toEqual([...base.slice(0, 19), "plan", "dir"]);
    expect(moveStatuslineSegment(base, "bogus", 1)).toEqual(base);
  });

  it("sanitizes unknown ids and duplicates before a write", () => {
    expect(sanitizeStatuslineOrder(["bogus", "cost", "cost", "model", 7 as never])).toEqual([
      "cost",
      "model",
    ]);
    expect(sanitizeStatuslineOrder([])).toEqual([]);
  });
});

describe("statusline order persistence through the profile store", () => {
  it("reorders, clears, and never writes unknown ids", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-statusline-order-"));
    const options = { cwd: process.cwd(), agentDir, projectTrusted: false };
    const read = createScopedSettingsReader(options);
    const write = createScopedSettingsUpdater(options);
    const readOrder = (): readonly string[] => {
      const raw = read("statusline")?.["order"];
      return Array.isArray(raw) ? (raw as readonly string[]) : [];
    };
    try {
      // Sibling keys survive an order-only write (the seam's merge shape).
      write("statusline", (current) => ({ ...current, tempo: true, order: ["model"] }));
      expect(read("statusline")).toEqual({ tempo: true, order: ["model"] });

      // Reorder persists and merges back through the reader.
      write("statusline", (current) => ({ ...current, order: ["dir", "cost", "model"] }));
      expect(read("statusline")).toEqual({ tempo: true, order: ["dir", "cost", "model"] });
      expect(effectiveStatuslineOrder(readOrder())).toEqual(["dir", "cost", "model"]);

      // Clear writes an empty whitelist; the HUD reads that as built-in order.
      write("statusline", (current) => ({ ...current, order: sanitizeStatuslineOrder([]) }));
      expect(readOrder()).toEqual([]);
      expect(effectiveStatuslineOrder(readOrder())).toEqual(STATUSLINE_ORDER_IDS);

      // Unknown ids are dropped before they reach disk.
      write("statusline", (current) => ({
        ...current,
        order: sanitizeStatuslineOrder(["bogus", "cost", "cost"]),
      }));
      expect(readOrder()).toEqual(["cost"]);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});

describe("statusline segment order editor", () => {
  beforeEach(() => initTheme("dark"));

  it("shows the built-in default order when the profile order is empty", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    const text = strip(selector.render(80).join("\n"));
    expect(text).toContain("statusline · personal");
    expect(text).toContain("01 blocked");
    selectSegment(selector, 19);
    expect(strip(selector.render(80).join("\n"))).toContain("20 dir");
  });

  it("lists every configured segment with its enabled state", () => {
    const { seam } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    expect(strip(selector.render(80).join("\n"))).toContain("01 model");
    expect(strip(selector.render(80).join("\n"))).toContain("02 context");
    expect(strip(selector.render(80).join("\n"))).toContain("-- blocked");
    selectSegment(selector, 10); // cost
    expect(strip(selector.render(80).join("\n"))).toContain("-- cost");
  });

  it("toggles membership and writes the whitelist", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selectSegment(selector, 10); // cost
    selector.handleInput(" ");
    expect(writes).toEqual([STATUSLINE_ORDER_IDS.filter((id) => id !== "cost")]);

    // Toggling back on appends at the end.
    selector.handleInput(" ");
    expect(writes).toEqual([
      STATUSLINE_ORDER_IDS.filter((id) => id !== "cost"),
      [...STATUSLINE_ORDER_IDS.filter((id) => id !== "cost"), "cost"],
    ]);
  });

  it("advertises the keys the handler already binds (legend-vs-handler agreement)", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    const text = strip(selector.render(80).join("\n"));
    // The legend used to say "enter or click toggles", omitting space even
    // though the handler has always bound it too.
    expect(text).toContain("space/enter or click toggles");
  });

  it("toggles on enter as well as space", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selectSegment(selector, 10); // cost
    selector.handleInput("\r");
    expect(writes).toEqual([STATUSLINE_ORDER_IDS.filter((id) => id !== "cost")]);
  });

  it("gives keyboard and pointer toggles the same write", () => {
    const keyboardFake = fakeStatusline([]);
    const keyboard = openEditor(keyboardFake.seam);
    keyboard.handleInput("\r");
    selectSegment(keyboard, 2); // context
    keyboard.handleInput(" ");

    const { seam, writes } = fakeStatusline([]);
    const pointer = new SettingsSelectorComponent(
      { ...config(), statusline: seam, settingsDeepLink: "appearance/statusline-order" },
      callbacks(),
    );
    pointer.handleInput("\r");
    const regions: RenderedRegion[] = [];
    pointer.render(80, context(regions));
    regions
      .find((region) => region.id === "statusline-item-context")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    expect(writes).toEqual(keyboardFake.writes);
  });

  it("reorders a segment and persists the new whitelist", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selectSegment(selector, 10); // cost
    selector.handleInput("]");
    // cost (index 10) swaps with cache (index 11) in the canonical order.
    expect(writes).toEqual([
      [...STATUSLINE_ORDER_IDS.slice(0, 10), "cache", "cost", ...STATUSLINE_ORDER_IDS.slice(12)],
    ]);
  });

  it("clears back to defaults with an empty whitelist", () => {
    const { seam, writes } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("c");
    expect(writes).toEqual([[]]);
  });

  it("never lets unknown ids reach the written whitelist", () => {
    const { seam, writes } = fakeStatusline(["model", "bogus", "model"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    const text = strip(selector.render(80).join("\n"));
    expect(text).toContain("01 model");
    expect(text).not.toContain("bogus");
    selectSegment(selector, 1); // model (canonical row 1)
    selector.handleInput(" "); // toggle model off
    expect(writes).toEqual([[]]);
  });

  it("gates the preview on the live statusline toggles, not hardcoded samples", () => {
    const { seam, setBlock } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    // Wide render so the line-2 soft segments survive width degradation.
    const render = (): string => strip(selector.render(160).join("\n"));
    // Everything off: the opt-in segments must not render.
    expect(render()).not.toContain("ttft");
    expect(render()).not.toContain("settings.ts");
    expect(render()).not.toContain("api.openai.com");

    // tempo alone (other toggles off keeps line 2 sparse enough that the
    // segment survives width fitting).
    setBlock({ tempo: true });
    expect(render()).toContain("ttft");
    setBlock({});
    expect(render()).not.toContain("ttft");

    // follow (line 1) + egress (line 2) fit at this width when toggled on.
    setBlock({ follow: true, egress: true });
    const on = render();
    expect(on).toContain("settings.ts");
    expect(on).toContain("api.openai.com");
    setBlock({});
    const off = render();
    expect(off).not.toContain("settings.ts");
    expect(off).not.toContain("api.openai.com");
  });
});

describe("statusline live re-read on settings edits", () => {
  it("repaints with the new profile order without a session reload", async () => {
    let profileStatusline: unknown = { order: ["model", "profile"] };
    const setFooter = vi.fn<(factory: unknown) => void>();
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const extensionContext = {
      mode: "tui",
      cwd: process.cwd(),
      model: { name: "test", id: "test", provider: "test" },
      activeProfileName: "personal",
      readScopedSettings: () => profileStatusline,
      getContextUsage: () => undefined,
      sessionManager: { getEntries: () => [], getHeader: () => undefined },
      modelRegistry: { find: () => undefined, isUsingOAuth: () => false },
      ui: {
        readUsageSnapshot: async () => ({
          providers: [],
          warnAt: 75,
          criticalAt: 90,
          freshnessMs: 60_000,
        }),
        setFooter,
        setWorkingIndicator: vi.fn<() => void>(),
        setWorkingMessage: vi.fn<() => void>(),
        notify: vi.fn<(message: string) => void>(),
        theme: { fg: (_color: string, text: string) => text },
      },
    } as unknown as ExtensionContext;

    await hooks.sessionStart({ type: "session_start", reason: "new" }, extensionContext);
    const factory = setFooter.mock.calls[0]?.[0] as (
      tui: unknown,
      theme: unknown,
      footerData: unknown,
    ) => {
      render(width: number): string[];
    };
    const theme = { fg: (_color: string, text: string) => text };
    const footerData = { getExtensionStatuses: () => new Map() };
    const footer = factory({ requestRender: vi.fn<() => void>() }, theme, footerData);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(footer.render(160).join("\n")).toContain("personal");

    profileStatusline = { order: ["model"] };
    hooks.refreshSettings?.();
    const after = footer.render(160).join("\n");
    expect(after).toContain("test");
    expect(after).not.toContain("personal");

    await hooks.sessionShutdown({ type: "session_shutdown", reason: "quit" }, extensionContext);
  });
});
