import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { visibleWidth } from "@synthryn/sypi-tui";
import {
  ReportWorkspaceComponent,
  type ReportWorkspaceTheme,
} from "@synthryn/sypi-coding-agent/extension-api";
import { describe, expect, it } from "vitest";

const theme: ReportWorkspaceTheme = {
  accent: (text) => text,
  muted: (text) => text,
  selected: (text) => text,
  warning: (text) => text,
};

function pointerContext(
  regions: RenderedRegion[],
  rowOffset: number = 0,
  columnOffset: number = 0,
): RenderContext {
  const context: RenderContext = {
    publish: (region) =>
      regions.push({
        ...region,
        column: region.column + columnOffset,
        row: region.row + rowOffset,
      }),
    offset: (rows, columns = 0) =>
      pointerContext(regions, rowOffset + rows, columnOffset + columns),
  };
  return context;
}

function component(
  results: unknown[],
  context: Record<string, string> = {},
): ReportWorkspaceComponent {
  return new ReportWorkspaceComponent({
    context,
    theme,
    onDone: (text) => results.push(text),
  });
}

function typeInto(workspace: ReportWorkspaceComponent, text: string): void {
  for (const character of text) workspace.handleInput(character);
}

describe("report workspace", () => {
  it("types one field and enters submits it", () => {
    const results: unknown[] = [];
    const workspace = component(results);
    typeInto(workspace, "board froze after finish");
    workspace.handleInput("\r");
    expect(results).toEqual(["board froze after finish"]);
  });

  it("treats a bare newline as submit, never a line break", () => {
    const results: unknown[] = [];
    const workspace = component(results);
    typeInto(workspace, "stuck on open");
    workspace.handleInput("\n");
    expect(results).toEqual(["stuck on open"]);
  });

  it("cancels through escape without saving", () => {
    const results: unknown[] = [];
    const workspace = component(results);
    typeInto(workspace, "half written");
    workspace.handleInput("\u001b");
    expect(results).toEqual([undefined]);
  });

  it("rejects a blank draft with a prompt instead of saving", () => {
    const results: unknown[] = [];
    const workspace = component(results);
    workspace.handleInput("\r");
    expect(results).toEqual([]);
    expect(workspace.render(80).join("\n")).toContain("write what happened");
  });

  it("backspaces over typed text", () => {
    const results: unknown[] = [];
    const workspace = component(results);
    typeInto(workspace, "frozen board");
    workspace.handleInput("\u007f");
    workspace.handleInput("\b");
    workspace.handleInput("\r");
    expect(results).toEqual(["frozen boa"]);
  });

  it("rejects likely credentials without saving them", () => {
    const results: unknown[] = [];
    const workspace = component(results);
    typeInto(workspace, " api_key=abcdefghijklmnop");
    workspace.handleInput("\r");
    expect(workspace.render(80).join("\n")).toContain("remove likely credential");
    expect(results).toEqual([]);
  });

  it("names exactly what gets attached and what never ships", () => {
    const workspace = component([], {
      app: "sypi 0.4.0",
      platform: "darwin",
      model: "local/test",
      repository: "fixture@dev",
    });
    const rendered = workspace.render(80).join("\n");
    expect(rendered).toContain("attached: sypi 0.4.0 · darwin · local/test · fixture@dev");
    expect(rendered).toContain("nothing else leaves this machine");
    expect(rendered).toContain("enter submit · esc close");
  });

  it("says attached: none when the host supplies no context", () => {
    const workspace = component([]);
    expect(workspace.render(80).join("\n")).toContain("attached: none");
  });

  it("keeps every line within the width at 20, 80, and 160 columns", () => {
    const workspace = component([]);
    for (const width of [20, 80, 160]) {
      const lines = workspace.render(width);
      expect(lines.length).toBe(5);
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    }
  });

  it("cancels through pointer dismissal like escape", () => {
    const results: unknown[] = [];
    const workspace = component(results);
    expect(workspace.inputLayer.pointerPolicy).toBe("full");
    workspace.inputLayer.handleInput({ type: "key", data: "\u001b" });
    const regions: RenderedRegion[] = [];
    workspace.render(160, pointerContext(regions));
    regions
      .find((region) => region.id === "report-field:details")
      ?.handlePointer({
        kind: "dismiss",
        column: 1,
        row: 1,
      });
    expect(results).toEqual([undefined, undefined]);
  });
});
