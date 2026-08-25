import {
  type Component,
  type PointerIntent,
  type RenderContext,
  type RenderedRegion,
  setKeybindings,
  TUI,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../../../src/core/keybindings.ts";
import { HomeSurfaceComponent } from "../../../src/modes/interactive/components/home-surface.ts";
import {
  renderSessionHint,
  SESSION_HINTS,
} from "../../../src/modes/interactive/components/session-hints.ts";
import {
  StartupDiagnosticsInboxComponent,
  type StartupDiagnostic,
} from "../../../src/modes/interactive/components/startup-diagnostics-inbox.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";

const ESC = String.fromCharCode(27);
const ANSI_SGR = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

function plain(lines: readonly string[]): string {
  return lines.join("\n").replace(ANSI_SGR, "");
}

function stripAnsi(value: string): string {
  return value.replace(ANSI_SGR, "");
}

function expectWidthBound(lines: readonly string[], width: number): void {
  for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
}

const diagnostics: readonly StartupDiagnostic[] = [
  {
    id: "model-catalog",
    severity: "error",
    summary: "model catalog needs attention",
    detail:
      "provider credentials could not be resolved; choose a configured provider or repair credentials",
    action: { id: "settings/providers", label: "open provider settings" },
  },
  {
    id: "tool-roster",
    severity: "warning",
    summary: "one local roster entry is unavailable",
    detail: "review installed tools before assigning that role",
    action: { id: "doctor", label: "run doctor" },
  },
];

describe("home surface", () => {
  beforeEach(() => {
    initTheme("dark");
    // The interactive runtime wires the app keybinding table into the global
    // manager; mirror that here so session-hint keys resolve without real state.
    setKeybindings(new KeybindingsManager());
  });

  it("keeps an intentional useful idle surface at 20, 80, and 160 columns", () => {
    const home = new HomeSurfaceComponent({
      version: "0.2.0",
      profile: "personal",
      model: "choose model",
      skillCount: 3,
      hint: SESSION_HINTS[0],
      diagnosticCount: 2,
    });

    for (const width of [20, 80, 160]) {
      const lines = home.render(width);
      expectWidthBound(lines, width);
      const output = plain(lines);
      expect(output).toContain("sypi");
      expect(output.split("\n").filter((line) => line.trim() === "sypi")).toHaveLength(1);
      expect(output).toContain("Ask anything");
      expect(output).toContain(width < 40 ? "/ palette" : "/ command palette");
      expect(output).toContain("/settings");
      expect(output).not.toContain("[Extensions]");
      expect(output).not.toContain("[Themes]");
    }
    expect(plain(home.render(80))).toContain("Ask anything, edit files, run tools");
    for (const width of [80, 160]) {
      expect(plain(home.render(width))).toContain("/resume");
      expect(plain(home.render(width))).toContain(stripAnsi(renderSessionHint(SESSION_HINTS[0])));
    }
  });

  it("keeps the historical wordmark on the wide surface", () => {
    const home = new HomeSurfaceComponent({
      version: "0.2.0",
      profile: "personal",
      model: "choose model",
      skillCount: 3,
      hint: SESSION_HINTS[0],
    });

    const lines = home.render(80);
    expect(
      plain(lines)
        .split("\n")
        .filter((line) => line.trim() === "sypi"),
    ).toHaveLength(1);
    expect(plain(lines)).toContain("█");
    expect(plain(lines)).not.toContain(ESC);
  });

  it("routes visible keyboard hints through equivalent pointer regions", () => {
    const actions: string[] = [];
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const home = new HomeSurfaceComponent(
      {
        version: "0.2.0",
        profile: "personal",
        model: "choose model",
        skillCount: 3,
        hint: SESSION_HINTS[0],
      },
      (action) => actions.push(action),
    );

    const output = plain(home.render(80, context));
    expect(output).toContain("/ command palette · /settings · /resume");
    expect(regions.map((region) => region.id)).toEqual([
      "home-commands",
      "home-settings",
      "home-sessions",
    ]);
    expect(regions.every((region) => region.clickOnly)).toBe(true);
    const activate: PointerIntent = { kind: "activate", column: 0, row: 0 };
    for (const region of regions) region.handlePointer(activate);
    expect(actions).toEqual(["commands", "settings", "sessions"]);
  });

  it("keeps star invite actions visible and release-clickable at twenty columns", async () => {
    const actions: string[] = [];
    const home = new HomeSurfaceComponent(
      {
        version: "0.2.0",
        profile: "personal",
        model: "choose model",
        skillCount: 3,
        hint: SESSION_HINTS[0],
        starNotice: {
          text: "star sypi on github · https://github.com/synthryn/sypi · s open · d dismiss",
          url: "https://github.com/synthryn/sypi",
        },
      },
      (action) => actions.push(action),
    );
    const terminal = new VirtualTerminal(20, 12);
    const tui = new TUI(terminal);
    const pointerOwner: Component = {
      inputLayer: {
        pointerPolicy: "full",
        handleInput: () => undefined,
      },
      invalidate: () => undefined,
      render: () => [],
    };
    tui.addChild(home);
    tui.addChild(pointerOwner);
    tui.setFocus(pointerOwner);
    tui.start();
    await tui.waitForRenderForTest();

    try {
      await terminal.flush();
      const viewport = terminal.getViewport();
      const starRow = viewport.findIndex((line) => line.includes("star: open · dismiss"));
      if (starRow < 0) throw new Error("compact star actions were not rendered");
      const starLine = viewport[starRow] ?? "";
      const openColumn = starLine.indexOf("open");
      const dismissColumn = starLine.indexOf("dismiss");
      if (openColumn < 0 || dismissColumn < 0)
        throw new Error("star action labels were not rendered");

      terminal.sendInput(`\x1b[<0;${openColumn + 1};${starRow + 1}M`);
      terminal.sendInput(`\x1b[<0;${openColumn + 1};${starRow + 1}m`);
      terminal.sendInput(`\x1b[<0;${dismissColumn + 1};${starRow + 1}M`);
      terminal.sendInput(`\x1b[<0;${dismissColumn + 1};${starRow + 1}m`);

      expect(actions).toEqual(["openStar", "dismissStar"]);
    } finally {
      tui.stop();
    }
  });
});

describe("startup diagnostics inbox", () => {
  beforeEach(() => {
    initTheme("dark");
  });

  it("stays compact until requested, then selects a concrete remedy", () => {
    const opened: string[] = [];
    const inbox = new StartupDiagnosticsInboxComponent(diagnostics, {
      onAction: (diagnostic) => opened.push(diagnostic.action.id),
    });

    const collapsed = plain(inbox.render(80));
    expect(collapsed).toContain("/settings");
    expect(collapsed).not.toContain("repair credentials");

    inbox.handleInput("\n");
    const expanded = plain(inbox.render(80));
    expect(expanded).toContain("repair credentials");
    expect(expanded).toContain("open provider settings");
    inbox.handleInput("\n");
    expect(opened).toEqual(["settings/providers"]);
  });

  it("opens, scrolls, and activates remedies through passive pointer regions", () => {
    const opened: string[] = [];
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const inbox = new StartupDiagnosticsInboxComponent(diagnostics, {
      onAction: (diagnostic) => opened.push(diagnostic.action.id),
    });

    inbox.render(80, context);
    const collapsed = regions.find((region) => region.id === "startup-diagnostics");
    expect(collapsed?.clickOnly).toBe(true);
    collapsed?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(inbox.isExpanded()).toBe(true);

    regions.length = 0;
    inbox.render(80, context);
    const wheel = regions.find((region) => region.id === "startup-diagnostics-wheel");
    expect(wheel?.wheelOnly).toBe(true);
    wheel?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });

    regions.length = 0;
    expect(plain(inbox.render(80, context))).toContain("> one local roster entry is unavailable");
    regions
      .find((region) => region.id === "startup-diagnostic-0-hover")
      ?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(plain(inbox.render(80))).toContain("> model catalog needs attention");
    regions
      .find((region) => region.id === "startup-diagnostic-1")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(opened).toEqual(["doctor"]);
  });

  it("reflows inbox at 20, 80, and 160 columns", () => {
    const inbox = new StartupDiagnosticsInboxComponent(diagnostics);
    inbox.setExpanded(true);
    for (const width of [20, 80, 160]) {
      const lines = inbox.render(width);
      expectWidthBound(lines, width);
      expect(lines.length).toBeGreaterThan(0);
    }
  });
});
