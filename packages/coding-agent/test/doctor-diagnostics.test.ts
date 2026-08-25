import { describe, expect, it } from "vitest";
import {
  createDiagnosticsBoard,
  diagnosticsItems,
  diagnosticsWorkspace,
  type DiagnosticsItem,
} from "../src/extension-api.ts";
import type { RenderedRegion, RenderContext, SelectListTheme } from "@synthryn/sypi-tui";

function pointerContext(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region) =>
      regions.push({ ...region, row: region.row + row, column: region.column + column }),
    offset: (rows, columns = 0) => pointerContext(regions, row + rows, column + columns),
  };
}

function paintHealth(health: "ok" | "warn" | "fail", text: string): string {
  const color = health === "ok" ? "32" : health === "warn" ? "33" : "31";
  return `\x1b[${color}m${text}\x1b[0m`;
}

describe("package-owned doctor diagnostics", () => {
  const listTheme: SelectListTheme = {
    selectedPrefix: (text) => text,
    selectedText: (text) => text,
    description: (text) => text,
    scrollInfo: (text) => text,
    noMatch: (text) => text,
  };

  it("projects health and next actions without extension-private types", () => {
    const workspace = diagnosticsWorkspace({
      overall: "warn",
      generatedAt: 1,
      probes: [
        {
          id: "auth",
          title: "provider auth",
          health: "warn",
          summary: "sign-in needed",
          detail: ["next: authenticate a provider"],
        },
      ],
    });

    expect(workspace.groups[0]?.rows[0]).toMatchObject({
      severity: "warn",
      label: "warning",
      nextAction: "next: authenticate a provider",
    });
  });

  it("keeps every group header lowercase beside the lowercase row labels", () => {
    const workspace = diagnosticsWorkspace({
      overall: "ok",
      generatedAt: 1,
      probes: [
        { id: "runtime", title: "runtime", health: "ok", summary: "ready", detail: [] },
        { id: "auth", title: "provider auth", health: "ok", summary: "ready", detail: [] },
        { id: "gate", title: "gate", health: "ok", summary: "ready", detail: [] },
        { id: "extensions", title: "extensions", health: "ok", summary: "ready", detail: [] },
        { id: "unclaimed", title: "unclaimed", health: "ok", summary: "ready", detail: [] },
      ],
    });

    expect(workspace.groups.map((group) => group.label)).toEqual([
      "runtime",
      "connectivity",
      "workspace",
      "optional features",
      "other",
    ]);
  });

  it("keeps terminal color findings in the runtime group", () => {
    const workspace = diagnosticsWorkspace({
      overall: "warn",
      generatedAt: 1,
      probes: [
        {
          id: "terminal",
          title: "terminal colors",
          health: "warn",
          summary: "kitty · none · tty",
          detail: ["next: relaunch with NO_COLOR removed"],
        },
      ],
    });

    expect(workspace.groups.find((group) => group.id === "runtime")?.rows[0]).toMatchObject({
      title: "terminal colors",
      nextAction: "next: relaunch with NO_COLOR removed",
    });
  });

  it("mentions a group's status once — the label carries the word, the summary only the glyph", () => {
    const warn = diagnosticsWorkspace({
      overall: "warn",
      generatedAt: 1,
      probes: [
        {
          id: "auth",
          title: "provider auth",
          health: "warn",
          summary: "sign-in needed",
          detail: [],
        },
      ],
    });
    const warnItem = diagnosticsItems(warn)[0];
    expect(warnItem?.description).not.toContain("warning");
    expect(warnItem?.description).toContain("sign-in needed");

    const ok = diagnosticsWorkspace({
      overall: "ok",
      generatedAt: 1,
      probes: [{ id: "auth", title: "provider auth", health: "ok", summary: "ready", detail: [] }],
    });
    expect(diagnosticsItems(ok)[0]?.description).toBe("1 check");
  });

  it("paints health states and keeps the empty result usable at narrow widths", () => {
    const items: readonly DiagnosticsItem[] = [
      { value: "runtime", label: "Runtime", severity: "ok", detail: [] },
      { value: "connectivity", label: "Connectivity", severity: "warn", detail: [] },
      { value: "workspace", label: "Workspace", severity: "fail", detail: [] },
    ];
    const board = createDiagnosticsBoard(
      items,
      () => [],
      listTheme,
      () => {},
      undefined,
      paintHealth,
    );
    const rendered = board.render(80).join("\n");
    expect(rendered).toContain("\x1b[32mok\x1b[0m");
    expect(rendered).toContain("\x1b[33mwarning\x1b[0m");
    expect(rendered).toContain("\x1b[31mfailed\x1b[0m");

    const empty = createDiagnosticsBoard(
      [],
      () => [],
      listTheme,
      () => {},
    );
    const narrow = empty.render(24).join("\n");
    expect(narrow).toContain("no checks reported");
    expect(narrow).toContain("recheck diagnostics");
  });

  const longDetail: readonly DiagnosticsItem[] = [
    {
      value: "runtime",
      label: "Runtime",
      severity: "warn",
      detail: Array.from({ length: 20 }, (_, index) => `detail line ${index + 1}`),
    },
  ];

  const openFirstDetail = (): ReturnType<typeof createDiagnosticsBoard> => {
    const board = createDiagnosticsBoard(
      longDetail,
      () => [],
      listTheme,
      () => {},
    );
    board.handleInput("\x1b[B");
    board.handleInput("\r");
    return board;
  };

  it("caps detail overflow to the board viewport with a scroll indicator", () => {
    const board = openFirstDetail();
    const rendered = board.render(80).join("\n");
    expect(rendered).toContain("warning - Runtime");
    expect(rendered).toContain("detail line 1");
    expect(rendered).toContain("detail line 6");
    expect(rendered).not.toContain("detail line 7");
    expect(rendered).toContain("(1-8/22)");
  });

  it("scrolls detail with arrow keys and pages", () => {
    const board = openFirstDetail();
    board.handleInput("\x1b[B");
    expect(board.render(80).join("\n")).toContain("detail line 7");
    board.handleInput("\x1b[6~");
    const paged = board.render(80).join("\n");
    expect(paged).toContain("detail line 8");
    expect(paged).toContain("detail line 15");
    expect(paged).not.toContain("detail line 16");
    board.handleInput("\x1b[5~");
    expect(board.render(80).join("\n")).toContain("detail line 7");
  });

  it("routes wheel scroll and right-click dismiss through the published detail region", () => {
    const board = openFirstDetail();
    const regions: RenderedRegion[] = [];
    board.render(80, pointerContext(regions));
    const region = regions[0];
    expect(region).toBeDefined();
    expect(region?.id).toBe("doctor-detail-scroll");
    expect(region?.height).toBe(8);
    expect(region).toMatchObject({ wheelOnly: true });
    expect(region?.clickOnly).toBeUndefined();
    expect(region?.activateOnRelease).toBeUndefined();

    region?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(board.render(80).join("\n")).toContain("warning - Runtime");
    region?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(board.render(80).join("\n")).toContain("detail line 7");

    region?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    expect(board.render(80).join("\n")).toContain("recheck diagnostics");
  });
});
