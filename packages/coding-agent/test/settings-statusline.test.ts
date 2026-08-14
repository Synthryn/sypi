import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, beforeEach, describe, expect, it } from "vitest";

import { type RenderContext, type RenderedRegion } from "@synthryn/sypi-tui";
import {
  createScopedSettingsReader,
  createScopedSettingsUpdater,
  DEFAULT_PROFILE,
} from "../src/core/profile.ts";
import {
  effectiveStatuslineOrder,
  moveStatuslineSegment,
  sanitizeStatuslineOrder,
  statuslineSegmentDisplayName,
  statuslineSegmentGroups,
  statuslinePresetOrder,
  STATUSLINE_SEGMENT_IDS,
  STATUSLINE_ORDER_NONE,
  toggleStatuslineSegment,
} from "../src/core/tui/statusline/statusline-order.ts";
import { createStatuslineLiveHooks } from "../src/core/tui/statusline/controller.ts";
import { renderHud, type HudState } from "../src/core/tui/statusline/hud-render.ts";
import { readStatuslineSettings } from "../src/core/tui/statusline/statusline-state.ts";
import { createSettingsStatuslineSeam } from "../src/modes/interactive/interactive-mode.ts";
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
    toolExecutionMode: "parallel",
    workingIndicator: "derived",
    showWorkingStatus: true,
    transport: "auto",
    httpIdleTimeoutMs: 30_000,
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    currentTheme: "dark",
    appearance: "dark",
    terminalTheme: "dark",
    availableThemes: ["dark"],
    hideThinkingBlock: false,
    toolOutputExpanded: false,
    showCacheMissNotices: true,
    collapseChangelog: false,
    enableInstallTelemetry: false,
    enableTelemetry: false,
    treeFilterMode: "default",
    showHardwareCursor: false,
    editorPaddingX: 0,
    composerPlaceholder: "Ask anything, edit files, run tools",
    outputPad: 0,
    autocompleteMaxVisible: 5,
    composerHistoryLimit: 100,
    quietStartup: false,
    updateCheck: true,
    showStarInvite: true,
    defaultProjectTrust: "ask",
    clearOnShrink: false,
    showTerminalProgress: true,
    warnings: {},
    doubleEscapeAction: "tree",
    enableAnalytics: false,
    retry: {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 2000,
      providerMaxRetryDelayMs: 60000,
    },
    externalEditorCommand: "nano",
    shell: {},
    codeBlockIndent: "  ",
    thinkingBudgets: {},
    branchSummary: { reserveTokens: 16384, skipPrompt: false },
    compactionTokens: { reserveTokens: 16384, keepRecentTokens: 20000 },
  };
}

function callbacks(): SettingsCallbacks {
  return {
    onProfilesOpen: noop,
    onResetOnboarding: noop,
    onResetToDefaults: noop,
    onAutoCompactChange: noop,
    onShowImagesChange: noop,
    onImageWidthCellsChange: noop,
    onAutoResizeImagesChange: noop,
    onBlockImagesChange: noop,
    onEnableSkillCommandsChange: noop,
    onSteeringModeChange: noop,
    onFollowUpModeChange: noop,
    onToolExecutionModeChange: noop,
    onWorkingIndicatorChange: noop,
    onShowWorkingStatusChange: noop,
    onTransportChange: noop,
    onHttpIdleTimeoutMsChange: noop,
    onThinkingLevelChange: noop,
    onThemeChange: noop,
    onAppearanceChange: noop,
    onHideThinkingBlockChange: noop,
    onToolOutputExpandedChange: noop,
    onShowCacheMissNoticesChange: noop,
    onCollapseChangelogChange: noop,
    onEnableInstallTelemetryChange: noop,
    onEnableTelemetryChange: noop,
    onTreeFilterModeChange: noop,
    onShowHardwareCursorChange: noop,
    onEditorPaddingXChange: noop,
    onComposerPlaceholderChange: noop,
    onOutputPadChange: noop,
    onAutocompleteMaxVisibleChange: noop,
    onComposerHistoryLimitChange: noop,
    onQuietStartupChange: noop,
    onUpdateCheckChange: noop,
    onShowStarInviteChange: noop,
    onDefaultProjectTrustChange: noop,
    onClearOnShrinkChange: noop,
    onShowTerminalProgressChange: noop,
    onWarningsChange: noop,
    onDoubleEscapeActionChange: noop,
    onEnableAnalyticsChange: noop,
    onRetryChange: noop,
    onHttpProxyChange: noop,
    onWebSocketConnectTimeoutMsChange: noop,
    onExternalEditorChange: noop,
    onShellChange: noop,
    onSessionDirChange: noop,
    onCodeBlockIndentChange: noop,
    onThinkingBudgetsChange: noop,
    onBranchSummaryChange: noop,
    onCompactionTokensChange: noop,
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
    // Sanitizes like the host seam, so `writes` is what would reach disk.
    setOrder: (order) => {
      const clean = sanitizeStatuslineOrder([...order]);
      block = { ...block, order: clean };
      writes.push(clean);
    },
    statuslineSettings: () => readStatuslineSettings(block),
  };
  return { seam, writes, setBlock: (next: Record<string, unknown>) => (block = next) };
}

/** What the footer actually paints from a written whitelist: the same settings
 *  parse the live controller runs, then the pure renderer it paints with. */
function hudLines(written: readonly string[]): readonly string[] {
  const settings = readStatuslineSettings({ order: [...written] });
  const state: HudState = {
    modelName: "test-model",
    profile: "personal",
    usage: [],
    costUsd: 1.2,
    dir: "~/work",
    ...(settings.order.length > 0 ? { order: settings.order } : {}),
  };
  return renderHud(state, Date.UTC(2026, 0, 1), 160).map((line) =>
    line.map((span) => span.text).join(""),
  );
}

function openEditor(seam: NonNullable<SettingsConfig["statusline"]>): SettingsSelectorComponent {
  return new SettingsSelectorComponent(
    { ...config(), statusline: seam, settingsDeepLink: "appearance/statusline-order" },
    callbacks(),
  );
}

function applyEditor(selector: SettingsSelectorComponent): void {
  selector.handleInput("a");
}

const ESC = String.fromCharCode(27);
const NEWLINE = String.fromCharCode(10);
const KEY_DOWN = `${ESC}[B`;
const KEY_LEFT = `${ESC}[D`;
const KEY_RIGHT = `${ESC}[C`;
const KEY_BACKTAB = `${ESC}[Z`;
const KEY_SHIFT_UP = `${ESC}[1;2A`;
const KEY_SHIFT_DOWN = `${ESC}[1;2B`;

/** Rendered submenu rows, ANSI stripped and lifted out of the settings pane's
 *  sidebar gutter, so assertions read the editor's own columns. The gutter
 *  thickens toward whichever pane is focused (`││ ` vs. ` ││`, no trailing
 *  space in the latter), so the cut point is the last gutter pipe itself
 *  rather than a "pipe followed by a space" delimiter that only one variant
 *  has. */
function rawEditorLines(selector: SettingsSelectorComponent, width = 80): readonly string[] {
  return strip(selector.render(width).join(NEWLINE))
    .split(NEWLINE)
    .map((line) => {
      const gutterEnd = line.lastIndexOf("│");
      return gutterEnd === -1 ? line : line.slice(gutterEnd + 1);
    });
}

function editorLines(selector: SettingsSelectorComponent, width = 80): readonly string[] {
  return rawEditorLines(selector, width).map((line) => line.trimStart());
}

/** Reverses the editor's display-name substitution (`usageLimit` renders as
 *  "usage-limit", etc.) so helpers below can keep working in terms of the
 *  stable persisted id, same as every other segment where display === id. */
const DISPLAY_NAME_TO_ID = new Map(
  STATUSLINE_SEGMENT_IDS.map((id) => [statuslineSegmentDisplayName(id), id]),
);
const toSegmentId = (token: string): string => DISPLAY_NAME_TO_ID.get(token) ?? token;

/** Segment id on the editor's cursor row, as the user sees it. */
function selectedSegment(selector: SettingsSelectorComponent): string | undefined {
  const row = editorLines(selector).find((line) => line.startsWith("→ "));
  const token = row === undefined ? undefined : row.split(" ").filter((part) => part !== "")[2];
  return token === undefined ? undefined : toSegmentId(token);
}

/** Move the submenu selection onto `id`, whatever grouping is on screen. */
function selectSegment(selector: SettingsSelectorComponent, id: string): void {
  if (editorLines(selector).some((line) => line.includes("segments · order view"))) {
    for (let step = 0; step <= STATUSLINE_SEGMENT_IDS.length; step += 1) {
      if (selectedSegment(selector) === id) return;
      selector.handleInput(KEY_DOWN);
    }
  } else {
    for (let groupIndex = 0; groupIndex < statuslineSegmentGroups().length; groupIndex += 1) {
      const group = statuslineSegmentGroups()[groupIndex];
      if (group === undefined) continue;
      for (let step = 0; step < group.ids.length; step += 1) {
        if (selectedSegment(selector) === id) return;
        selector.handleInput(KEY_DOWN);
      }
      if (groupIndex < statuslineSegmentGroups().length - 1) selector.handleInput("\t");
    }
  }
  throw new Error(`statusline editor never selected ${id}`);
}

/** Step through every segment row once, collecting ids and every rendered row. */
function walkEditor(selector: SettingsSelectorComponent): {
  readonly ids: readonly string[];
  readonly lines: readonly string[];
} {
  const ids: string[] = [];
  const lines = new Set<string>();
  for (let step = 0; step < STATUSLINE_SEGMENT_IDS.length; step += 1) {
    for (const line of editorLines(selector)) lines.add(line.trimEnd());
    const id = selectedSegment(selector);
    if (id !== undefined) ids.push(id);
    selector.handleInput(KEY_DOWN);
  }
  return { ids, lines: [...lines] };
}

const SEGMENT_ROW = /^(?:→ )?(?:(\d{2}|--) |(?:on|off) )(\S+)/u;

/** Segment ids the editor shows with a display position, top to bottom. */
function positionedRows(selector: SettingsSelectorComponent): readonly string[] {
  const ids: string[] = [];
  for (const line of editorLines(selector)) {
    const match = SEGMENT_ROW.exec(line);
    if (match?.[2] !== undefined && match[1] !== "--") ids.push(toSegmentId(match[2]));
  }
  return ids;
}

describe("statusline order helpers", () => {
  it("treats empty and absent order as the built-in default", () => {
    expect(effectiveStatuslineOrder([])).toEqual(STATUSLINE_SEGMENT_IDS);
    expect(effectiveStatuslineOrder(undefined)).toEqual(STATUSLINE_SEGMENT_IDS);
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
    const base = [...STATUSLINE_SEGMENT_IDS];
    // cost (index 10) swaps with cache (index 11) in the canonical order.
    const moved = moveStatuslineSegment(base, "cost", 1);
    expect(moved).toEqual([...base.slice(0, 10), "cache", "cost", ...base.slice(12)]);
    expect(moveStatuslineSegment(base, "blocked", -1)).toEqual(base);
    expect(moveStatuslineSegment(base, "dir", 1)).toEqual([...base.slice(0, 19), "plan", "dir"]);
    expect(moveStatuslineSegment(base, "bogus", 1)).toEqual(base);
  });

  it("buckets every segment into exactly one editor category", () => {
    const groups = statuslineSegmentGroups();
    const ids = groups.flatMap((group) => group.ids);
    expect(ids.toSorted()).toEqual(STATUSLINE_SEGMENT_IDS.toSorted());
    expect(new Set(ids).size).toBe(STATUSLINE_SEGMENT_IDS.length);
    expect(new Set(groups.map((group) => group.id)).size).toBe(groups.length);
    for (const group of groups) expect(group.label).not.toBe("");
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
      expect(effectiveStatuslineOrder(readOrder())).toEqual(STATUSLINE_SEGMENT_IDS);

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

describe("statusline settings seam layering", () => {
  it("writes the layer it reads, and refuses to write behind a project pin", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-statusline-seam-"));
    const cwd = mkdtempSync(join(tmpdir(), "sypi-statusline-project-"));
    const globalOrder = (): unknown => {
      // The seam writes to the effective profile, which on a fresh state
      // directory is the default profile name.
      const body: unknown = JSON.parse(
        readFileSync(join(agentDir, "profiles", `${DEFAULT_PROFILE}.json`), "utf8"),
      );
      return (body as { statusline?: { order?: unknown } }).statusline?.order;
    };
    try {
      let refreshes = 0;
      const trusted = createSettingsStatuslineSeam(
        agentDir,
        () => cwd,
        () => true,
        () => {
          refreshes += 1;
        },
      );

      // No project layer: what the editor reads is the file it writes.
      expect(trusted.orderPinnedBy?.()).toBeUndefined();
      trusted.setOrder(["model", "dir"]);
      expect(trusted.order()).toEqual(["model", "dir"]);
      expect(globalOrder()).toEqual(["model", "dir"]);
      expect(refreshes).toBe(1);

      // A trusted project layer pins the order, and that layer wins in the
      // effective profile the HUD renders from.
      mkdirSync(join(cwd, ".sypi"), { recursive: true });
      writeFileSync(
        join(cwd, ".sypi", "profile.json"),
        JSON.stringify({ statusline: { order: ["dir", "branch"] } }),
      );
      expect(trusted.orderPinnedBy?.()).toBe(".sypi/profile.json");
      expect(trusted.order()).toEqual(["dir", "branch"]);

      // So a write is refused rather than landing on the global file, which
      // the user is not looking at and which the pin would outrank anyway.
      trusted.setOrder(["branch", "dir"]);
      expect(globalOrder()).toEqual(["model", "dir"]);
      expect(refreshes).toBe(1);

      // Untrusted project: the layer is invisible to reads, so it cannot pin.
      const untrusted = createSettingsStatuslineSeam(
        agentDir,
        () => cwd,
        () => false,
      );
      expect(untrusted.orderPinnedBy?.()).toBeUndefined();
      expect(untrusted.order()).toEqual(["model", "dir"]);
      untrusted.setOrder(["cost"]);
      expect(globalOrder()).toEqual(["cost"]);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("statusline segment order editor", () => {
  beforeEach(() => initTheme("dark"));

  it("tabs between categories, listing every segment of the active group once", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    const ids: string[] = [];
    const lines = new Set<string>();
    // A wide render keeps every chip on the tab strip visible.
    for (const group of statuslineSegmentGroups()) {
      for (const line of editorLines(selector, 200)) lines.add(line.trimEnd());
      for (let index = 0; index < group.ids.length; index += 1) {
        const id = selectedSegment(selector);
        if (id !== undefined) ids.push(id);
        selector.handleInput(KEY_DOWN);
      }
      selector.handleInput("\t"); // next tab
    }
    expect(ids.toSorted()).toEqual(STATUSLINE_SEGMENT_IDS.toSorted());
    expect(new Set(ids).size).toBe(STATUSLINE_SEGMENT_IDS.length);
    // The group names are tab chips now, not heading rows; they share one
    // strip line, so assert on the joined text rather than a whole line.
    const rendered = [...lines].join(NEWLINE);
    for (const group of statuslineSegmentGroups()) {
      expect(rendered).toContain(`\u{f00c} ${group.label}`);
    }
  });

  it("switches category with tab/arrows and shows the switched group's segments", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    const groups = statuslineSegmentGroups();
    const first = groups[0];
    const second = groups[1];
    const third = groups[2];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(third).toBeDefined();
    // The active tab's rows are the only rows, in that group's order.
    expect(positionedRows(selector)).toEqual(first?.ids);
    selector.handleInput("\t");
    expect(positionedRows(selector)).toEqual(second?.ids);
    selector.handleInput(KEY_RIGHT);
    expect(positionedRows(selector)).toEqual(third?.ids);
    selector.handleInput(KEY_BACKTAB);
    expect(positionedRows(selector)).toEqual(second?.ids);
    selector.handleInput(KEY_LEFT);
    expect(positionedRows(selector)).toEqual(first?.ids);
  });

  it("keeps every segment reachable in the order view, split shown from hidden", () => {
    const { seam } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    const { ids, lines } = walkEditor(selector);
    expect(ids.toSorted()).toEqual(STATUSLINE_SEGMENT_IDS.toSorted());
    expect(lines).toContain("shown · 2");
    expect(lines).toContain(`hidden · ${STATUSLINE_SEGMENT_IDS.length - 2}`);
  });

  it("shows the built-in default order when the profile order is empty", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    expect(editorLines(selector).join(NEWLINE)).toContain("statusline · personal");
    selectSegment(selector, "blocked");
    expect(editorLines(selector).join(NEWLINE)).toContain("01 blocked");
    selectSegment(selector, "dir");
    expect(editorLines(selector).join(NEWLINE)).toContain("20 dir");
  });

  it("lists every configured segment with its enabled state", () => {
    const { seam } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    selectSegment(selector, "model");
    expect(editorLines(selector).join(NEWLINE)).toContain("01 model");
    selectSegment(selector, "context");
    expect(editorLines(selector).join(NEWLINE)).toContain("02 context");
    selectSegment(selector, "blocked");
    expect(editorLines(selector).join(NEWLINE)).toContain("-- blocked");
    selectSegment(selector, "cost");
    expect(editorLines(selector).join(NEWLINE)).toContain("-- cost");
    expect(editorLines(selector).find((line) => line.startsWith("→ "))).toContain("off");
  });

  it("centers a bounded panel and keeps selection detail stable for keyboard moves", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    const before = rawEditorLines(selector, 240);
    const title = before.find((line) => line.includes("statusline · personal"));
    expect(title).toMatch(/^ +statusline · personal/u);
    expect(editorLines(selector, 240).join(NEWLINE)).toContain("selected · model · position 2/");
    expect(editorLines(selector, 240).join(NEWLINE)).toContain("model — current model");

    selector.handleInput(KEY_DOWN);
    const after = rawEditorLines(selector, 240);
    expect(after).toHaveLength(before.length);
    expect(editorLines(selector, 240).join(NEWLINE)).toContain("selected · context · position 3/");
  });

  it("previews membership and writes the whitelist on apply", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("\t");
    selector.handleInput("\t"); // cost & limits tab
    selectSegment(selector, "cost");
    selector.handleInput(" ");
    expect(writes).toEqual([]);
    applyEditor(selector);
    expect(writes).toEqual([STATUSLINE_SEGMENT_IDS.filter((id) => id !== "cost")]);

    // Toggling back on appends at the end.
    const reopened = openEditor(seam);
    reopened.handleInput("\r");
    reopened.handleInput("\t");
    reopened.handleInput("\t");
    selectSegment(reopened, "cost");
    reopened.handleInput(" ");
    applyEditor(reopened);
    expect(writes).toEqual([
      STATUSLINE_SEGMENT_IDS.filter((id) => id !== "cost"),
      [...STATUSLINE_SEGMENT_IDS.filter((id) => id !== "cost"), "cost"],
    ]);
  });

  it("discards a pending membership preview on escape", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput(" ");
    selector.handleInput(ESC);
    expect(writes).toEqual([]);
  });

  it("keeps the cursor at the vacated slot instead of following a toggled segment into hidden", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    // The default ordered checklist is the stable reorder/toggle surface.
    selectSegment(selector, "model");
    const cursorRowBefore = editorLines(selector).findIndex((line) => line.startsWith("→ "));

    selector.handleInput(" "); // hide model: it moves to the bottom of the hidden group

    // The cursor lands on whichever segment now fills the row model vacated,
    // not on model itself down in the hidden group — so the viewport never
    // has to jump to keep the cursor in view.
    expect(selectedSegment(selector)).toBe("context");
    const cursorRowAfter = editorLines(selector).findIndex((line) => line.startsWith("→ "));
    expect(Math.abs(cursorRowAfter - cursorRowBefore)).toBeLessThanOrEqual(1);
  });

  it("does not yank the viewport when hiding the last row in the list either", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    // The default ordered checklist lists every id, including both renamed ones.
    selectSegment(selector, "plan"); // last id in canonical order: no row below it
    const cursorRowBefore = editorLines(selector).findIndex((line) => line.startsWith("→ "));

    selector.handleInput(" ");

    // Nothing slides into plan's old slot (it was the last row), so the cursor
    // falls back to the nearest row above rather than tracking plan down to
    // wherever the now-created "hidden" bucket happens to place it.
    const cursorRowAfter = editorLines(selector).findIndex((line) => line.startsWith("→ "));
    expect(Math.abs(cursorRowAfter - cursorRowBefore)).toBeLessThanOrEqual(1);
  });

  it("renders the two camelCase segment ids with a display name, ids unchanged on disk", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    const text = editorLines(selector, 120).join(NEWLINE);
    expect(text).toContain("usage-limit");
    expect(text).toContain("agents-pill");
    expect(text).not.toContain("usageLimit");
    expect(text).not.toContain("agentsPill");

    // The persisted id is untouched by the display substitution.
    selectSegment(selector, "usageLimit");
    selector.handleInput(" ");
    applyEditor(selector);
    expect(writes.at(-1)).toEqual(STATUSLINE_SEGMENT_IDS.filter((id) => id !== "usageLimit"));
  });

  it("advertises exactly the keys the handler binds, with no checkbox-shaped move", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    const wide = editorLines(selector, 200).join(NEWLINE);
    expect(wide).toContain("←→ groups");
    expect(wide).toContain("space or click toggles");
    expect(wide).toContain("1/2/3 layouts");
    expect(wide).toContain("v advanced");
    expect(wide).toContain("esc cancels");
    expect(wide).toContain("click footer actions");
    selector.handleInput("v");
    const advanced = editorLines(selector, 200).join(NEWLINE);
    expect(advanced).toContain("segments · order view");
    expect(advanced).toContain("↑ move up");
    expect(advanced).not.toContain("←→ groups");
  });

  it("applies the compact layout from the keyboard", () => {
    const { seam, writes } = fakeStatusline(["model"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("1");
    expect(editorLines(selector, 200).join(NEWLINE)).toContain("preview · 7/21 shown");
    applyEditor(selector);
    expect(writes).toEqual([statuslinePresetOrder("compact")]);
  });

  it("keeps preset clicks and keyboard layouts on the same write path", () => {
    const keyboard = fakeStatusline(["model"]);
    const keyboardSelector = openEditor(keyboard.seam);
    keyboardSelector.handleInput("\r");
    keyboardSelector.handleInput("2");
    applyEditor(keyboardSelector);

    const pointer = fakeStatusline(["model"]);
    const pointerSelector = openEditor(pointer.seam);
    pointerSelector.handleInput("\r");
    const regions: RenderedRegion[] = [];
    pointerSelector.render(200, context(regions));
    expect(regions.find((region) => region.id === "statusline-preset-balanced")?.clickOnly).toBe(
      true,
    );
    regions
      .find((region) => region.id === "statusline-preset-balanced")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    applyEditor(pointerSelector);

    expect(pointer.writes).toEqual(keyboard.writes);
  });

  it("applies a space toggle on enter", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("\t");
    selector.handleInput("\t"); // cost & limits tab
    selectSegment(selector, "cost");
    selector.handleInput(" ");
    selector.handleInput("\r");
    expect(writes).toEqual([STATUSLINE_SEGMENT_IDS.filter((id) => id !== "cost")]);
  });

  it("gives keyboard and pointer toggles the same write", () => {
    const keyboardFake = fakeStatusline([]);
    const keyboard = openEditor(keyboardFake.seam);
    keyboard.handleInput("\r");
    keyboard.handleInput("\t"); // context & tokens tab
    selectSegment(keyboard, "context");
    keyboard.handleInput(" ");
    applyEditor(keyboard);

    const { seam, writes } = fakeStatusline([]);
    const pointer = new SettingsSelectorComponent(
      { ...config(), statusline: seam, settingsDeepLink: "appearance/statusline-order" },
      callbacks(),
    );
    pointer.handleInput("\r");
    pointer.handleInput("\t"); // context & tokens tab
    const regions: RenderedRegion[] = [];
    pointer.render(80, context(regions));
    expect(
      regions.find((region) => region.id === "statusline-item-context")?.activateOnRelease,
    ).toBe(true);
    regions
      .find((region) => region.id === "statusline-item-context")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    pointer.handleInput("a");
    expect(writes).toEqual(keyboardFake.writes);
  });

  it("stops trackpad momentum at the first statusline row", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    const first = regions.find((region) => region.id === "statusline-item-model");
    expect(first).toBeDefined();
    first?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    selector.handleInput(" ");
    applyEditor(selector);
    expect(writes).toEqual([STATUSLINE_SEGMENT_IDS.filter((id) => id !== "model")]);
  });

  it("reorders a segment with the bracket keys and persists the new whitelist", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("\t");
    selector.handleInput("\t"); // cost & limits tab
    selectSegment(selector, "cost");
    selector.handleInput("]");
    applyEditor(selector);
    // cost (index 10) swaps with cache (index 11) in the canonical order.
    expect(writes).toEqual([
      [
        ...STATUSLINE_SEGMENT_IDS.slice(0, 10),
        "cache",
        "cost",
        ...STATUSLINE_SEGMENT_IDS.slice(12),
      ],
    ]);
  });

  it("reorders with shift+arrows, the keys the legend leads with", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("\t");
    selector.handleInput("\t"); // cost & limits tab
    selectSegment(selector, "cost");
    selector.handleInput(KEY_SHIFT_DOWN);
    applyEditor(selector);
    expect(writes).toEqual([
      [
        ...STATUSLINE_SEGMENT_IDS.slice(0, 10),
        "cache",
        "cost",
        ...STATUSLINE_SEGMENT_IDS.slice(12),
      ],
    ]);
  });

  it("reorders from the pointer move buttons", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    selector.handleInput("\t");
    selector.handleInput("\t"); // cost & limits tab
    selectSegment(selector, "cost");
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    regions
      .find((region) => region.id === "statusline-move-down")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    applyEditor(selector);
    expect(writes).toEqual([
      [
        ...STATUSLINE_SEGMENT_IDS.slice(0, 10),
        "cache",
        "cost",
        ...STATUSLINE_SEGMENT_IDS.slice(12),
      ],
    ]);
  });

  it("leaves a hidden segment and an edge segment where they are", () => {
    const { seam, writes } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("\t");
    selector.handleInput("\t"); // cost & limits tab
    selectSegment(selector, "cost"); // hidden: no slot to move within
    selector.handleInput("]");
    selector.handleInput(KEY_SHIFT_UP);
    expect(writes).toEqual([]);

    selector.handleInput(KEY_BACKTAB); // context & tokens
    selector.handleInput(KEY_BACKTAB); // model & speed
    selectSegment(selector, "model"); // first shown: already at the top
    selector.handleInput(KEY_SHIFT_UP);
    expect(writes).toEqual([]);
  });

  it("moves the row in the order view and persists exactly the order shown", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    selectSegment(selector, "cost");
    expect(positionedRows(selector)).toContain("cost");

    selector.handleInput(KEY_SHIFT_DOWN);
    const after = positionedRows(selector);
    expect(after.indexOf("cache")).toBeLessThan(after.indexOf("cost"));
    // What the rows show is a window onto exactly what was written.
    expect(writes).toEqual([]);
    applyEditor(selector);
    expect(writes.at(-1)?.join(" ")).toContain(after.join(" "));
  });

  it("clears back to defaults with an empty whitelist, after confirming", () => {
    const { seam, writes } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("c");
    // Armed, not yet written: a careful reorder should survive a stray `c`.
    expect(writes).toEqual([]);
    expect(editorLines(selector).join(NEWLINE)).toContain(
      "restore the built-in default order in this editor?",
    );
    selector.handleInput("\r");
    applyEditor(selector);
    expect(writes).toEqual([[]]);
  });

  it("leaves the saved order untouched when the restore-defaults confirm is cancelled", () => {
    const { seam, writes } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    selectSegment(selector, "model");
    selector.handleInput("c");
    selector.handleInput(ESC);
    expect(writes).toEqual([]);
    // The confirm prompt is gone and the editor works normally again: the
    // customised order is still what it was, untouched by the cancelled run.
    expect(editorLines(selector).join(NEWLINE)).not.toContain(
      "restore the built-in default order?",
    );
    expect(positionedRows(selector)).toEqual(["model", "context"]);
    selector.handleInput(" ");
    applyEditor(selector);
    expect(writes).toEqual([["context"]]);
  });

  it("ignores other keys while a restore-defaults confirm is armed", () => {
    const { seam, writes } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("c");
    selector.handleInput(" "); // would toggle, if it were not swallowed
    selector.handleInput("v"); // would switch view
    selector.handleInput(KEY_SHIFT_DOWN); // would move
    expect(writes).toEqual([]);
    expect(editorLines(selector).join(NEWLINE)).toContain(
      "restore the built-in default order in this editor?",
    );
  });

  it("restores defaults from the pointer button too, after a second confirming click", () => {
    const { seam, writes } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    const regions: RenderedRegion[] = [];
    selector.render(200, context(regions));
    regions
      .find((region) => region.id === "statusline-defaults")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(writes).toEqual([]);

    const confirmRegions: RenderedRegion[] = [];
    selector.render(200, context(confirmRegions));
    const ids = confirmRegions.map((region) => region.id);
    expect(ids).toContain("statusline-defaults-confirm");
    expect(ids).toContain("statusline-defaults-cancel");
    expect(ids).not.toContain("statusline-defaults");
    confirmRegions
      .find((region) => region.id === "statusline-defaults-confirm")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(writes).toEqual([]);
    applyEditor(selector);
    expect(writes).toEqual([[]]);
  });

  it("cancels the restore-defaults confirm from the pointer button without writing", () => {
    const { seam, writes } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("c");
    const regions: RenderedRegion[] = [];
    selector.render(200, context(regions));
    regions
      .find((region) => region.id === "statusline-defaults-cancel")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(writes).toEqual([]);
    expect(positionedRows(selector)).toEqual(["model", "tps", "tempo", "latency"]);
  });

  it("keeps the move buttons when the pane is too narrow for every button", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    const narrow: RenderedRegion[] = [];
    selector.render(80, context(narrow));
    const ids = narrow.map((region) => region.id);
    expect(ids).toContain("statusline-move-up");
    expect(ids).toContain("statusline-move-down");
    // Buttons are dropped whole rather than drawn half-clickable.
    const row = editorLines(selector).find((line) => line.includes("move up")) ?? "";
    for (const label of ["↑ move up", "↓ move down"]) expect(row).toContain(label);
    expect(row.endsWith("…")).toBe(false);
  });

  it("never lets unknown ids reach the written whitelist", () => {
    const { seam, writes } = fakeStatusline(["model", "bogus", "model"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    selectSegment(selector, "model");
    const text = editorLines(selector).join(NEWLINE);
    expect(text).toContain("01 model");
    expect(text).not.toContain("bogus");
    selector.handleInput(" "); // toggle the last shown segment off
    applyEditor(selector);
    expect(writes).toEqual([[STATUSLINE_ORDER_NONE]]);
    // The write is only half the story: what it renders is the assertion that
    // matters, since a bare [] would read back as "show every segment".
    expect(hudLines(writes[0] ?? [])).toEqual([]);
  });

  it("hides every segment when the last one is toggled off, instead of showing all of them", () => {
    const { seam, writes } = fakeStatusline(["model"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selectSegment(selector, "model");
    selector.handleInput(" ");

    expect(writes).toEqual([]);
    expect(editorLines(selector).join(NEWLINE)).toContain("off model · current model");
    applyEditor(selector);
    const written = writes.at(-1) ?? [];
    expect(written).not.toEqual([]);
    expect(hudLines(written)).toEqual([]);

    // Toggling one back on drops the marker and shows exactly that segment.
    const reopened = openEditor(seam);
    reopened.handleInput("\r");
    selectSegment(reopened, "model");
    reopened.handleInput(" ");
    applyEditor(reopened);
    const back = writes.at(-1) ?? [];
    expect(back).toEqual(["model"]);
    expect(hudLines(back).join(NEWLINE)).toContain("test-model");
    expect(hudLines(back).join(NEWLINE)).not.toContain("~/work");
  });

  it("still restores every segment through the defaults key", () => {
    const { seam, writes } = fakeStatusline(["model"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("c");
    selector.handleInput("\r"); // confirm
    applyEditor(selector);
    expect(writes).toEqual([[]]);
    // An empty whitelist stays the "use the built-in default" spelling.
    const rendered = hudLines(writes[0] ?? []).join(NEWLINE);
    expect(rendered).toContain("test-model");
    expect(rendered).toContain("~/work");
  });

  it("switches to the live order view when moving a selected segment", () => {
    const { seam, writes } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selectSegment(selector, "tps");
    const before = positionedRows(selector);
    expect(before).toContain("tps");

    selector.handleInput(KEY_SHIFT_UP);
    const after = positionedRows(selector);
    expect(after).not.toEqual(before);
    expect(editorLines(selector).join(NEWLINE)).toContain("order view");
    expect(editorLines(selector).join(NEWLINE)).toContain("selected · tps · position 4/");
    expect(writes).toEqual([]);
    applyEditor(selector);
    expect(writes.at(-1)?.indexOf("tps")).toBeLessThan(writes.at(-1)?.indexOf("usageLimit") ?? -1);
  });

  it("lists a project-pinned order read-only rather than writing a file the user is not looking at", () => {
    const { seam, writes } = fakeStatusline(["dir", "branch"]);
    const selector = openEditor({ ...seam, orderPinnedBy: () => ".sypi/profile.json" });
    selector.handleInput("\r");
    selector.handleInput("v");
    selectSegment(selector, "dir");
    const text = editorLines(selector, 120).join(NEWLINE);
    expect(text).toContain("read-only");
    expect(text).toContain(".sypi/profile.json");
    // A pinned order still shows the tabs, still navigable, and says so.
    expect(text).not.toContain("←→ groups");
    // The pinned order is still what the editor lists: it shows the HUD's truth.
    expect(text).toContain("01 dir");
    selectSegment(selector, "branch");
    expect(editorLines(selector, 120).join(NEWLINE)).toContain("02 branch");

    selector.handleInput(" "); // toggle
    selector.handleInput(KEY_SHIFT_DOWN); // move
    selector.handleInput("c"); // restore defaults
    expect(writes).toEqual([]);
    // The pointer actions that mutate are gone too, so nothing is offered that
    // cannot take effect; the view switch stays.
    const regions: RenderedRegion[] = [];
    selector.render(200, context(regions));
    const ids = regions.map((region) => region.id);
    expect(ids).toContain("statusline-view");
    expect(ids).not.toContain("statusline-move-up");
    expect(ids).not.toContain("statusline-defaults");
    regions
      .find((region) => region.id === "statusline-item-dir")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(writes).toEqual([]);
  });

  it("keeps the tabs navigable when the order is pinned read-only", () => {
    const { seam, writes } = fakeStatusline(["dir", "branch"]);
    const selector = openEditor({ ...seam, orderPinnedBy: () => ".sypi/profile.json" });
    selector.handleInput("\r");
    selector.handleInput(KEY_LEFT);
    selector.handleInput(KEY_LEFT);
    expect(selectedSegment(selector)).toBe("dir");
    // Still read-only on the switched tab: mutation keys stay inert.
    selector.handleInput(" ");
    selector.handleInput(KEY_SHIFT_DOWN);
    selector.handleInput("c");
    expect(writes).toEqual([]);
  });

  it("does not switch tabs while a restore-defaults confirm is armed", () => {
    const { seam, writes } = fakeStatusline(["model", "context"]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("c");
    selector.handleInput("\t");
    expect(selectedSegment(selector)).toBe("model"); // still the first tab
    selector.handleInput("\r"); // confirm
    applyEditor(selector);
    expect(writes).toEqual([[]]);
  });

  it("lands the category tab on the selected segment's group when the view switches", () => {
    const { seam } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    selector.handleInput("v");
    selectSegment(selector, "cost"); // in the cost & limits group
    selector.handleInput("v"); // back to category
    expect(editorLines(selector, 200).join(NEWLINE)).toContain("on cost · main + subagent cost");
  });

  it("gates the preview on the live statusline toggles, not hardcoded samples", () => {
    const { seam, setBlock } = fakeStatusline([]);
    const selector = openEditor(seam);
    selector.handleInput("\r");
    // Wide render so the line-2 soft segments survive width degradation.
    const render = (): string => strip(selector.render(160).join("\n"));
    expect(render()).not.toContain("Anthropic");
    expect(render()).not.toContain("5h");
    expect(render()).not.toContain("7d");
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
