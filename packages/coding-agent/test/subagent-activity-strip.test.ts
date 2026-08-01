import { describe, expect, it } from "vitest";
import {
	canOpenSubagentActivity,
  createSubagentActivityStrip,
  isSubagentActivityShortcut,
  renderSubagentActivityStrip,
  type SubagentActivityRecord,
  type SubagentActivitySnapshot,
} from "../src/index.ts";
import { visibleWidth } from "@synthryn/sypi-tui";

const fg = (_color: string, text: string): string => text;

function record(over: Partial<SubagentActivityRecord> = {}): SubagentActivityRecord {
  return {
    name: "reviewer",
    task: "review authentication boundaries",
    status: "running",
    startedAt: 1_000,
    ...over,
  };
}

function snapshot(active: readonly SubagentActivityRecord[]): SubagentActivitySnapshot {
  return { active };
}

describe("subagent activity strip", () => {
  it("uses stable task intent instead of volatile lifecycle metadata", () => {
    const lines = renderSubagentActivityStrip(snapshot([record()]), 6_000, fg, 80);
    const body = lines.join("\n");
    expect(body).toContain("review authentication boundaries");
    expect(body).toContain("running · 5s");
    expect(body).toContain("alt+a details");
  });

  it("is empty without active agents", () => {
    expect(renderSubagentActivityStrip(snapshot([]), 0, fg, 80)).toEqual([]);
    expect(canOpenSubagentActivity(snapshot([]))).toBe(false);
  });

  it("stays bounded and preserves an inline drill-in hint at narrow widths", () => {
    const active = Array.from({ length: 5 }, (_, index) =>
      record({ name: `worker-${index}` }),
    );
    const lines = renderSubagentActivityStrip(snapshot(active), 2_000, fg, 20);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("alt+a open");
    expect(lines.at(-1)).toContain("+3 more");
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("reads a fresh service snapshot on every render", () => {
    let active: readonly SubagentActivityRecord[] = [record()];
    const strip = createSubagentActivityStrip({ snapshot: () => snapshot(active), now: () => 2_000, fg, onOpen: () => {} });
    expect(strip.render(80).join("\n")).toContain("reviewer");
    active = [];
    expect(strip.render(80)).toEqual([]);
  });

  it("opens details through one keyboard and rendered-pointer action", () => {
    const opened: string[] = [];
    const published: Array<{ readonly handlePointer: (intent: { readonly kind: "activate" }) => void }> = [];
    const strip = createSubagentActivityStrip({
      snapshot: () => snapshot([record()]),
      now: () => 2_000,
      fg,
      onOpen: () => opened.push("details"),
    });
    const context = {
      publish: (region: { readonly handlePointer: (intent: { readonly kind: "activate" }) => void }) => published.push(region),
      offset: () => context,
    };

    strip.render(20, context);
    strip.handleInput?.("\x1ba");
    published[0]?.handlePointer({ kind: "activate" });

    expect(isSubagentActivityShortcut("\x1ba")).toBe(true);
    expect(opened).toEqual(["details", "details"]);
  });

  it("does not expose a keyboard-only details action when no pointer region renders", () => {
    const opened: string[] = [];
    const published: unknown[] = [];
    const strip = createSubagentActivityStrip({
      snapshot: () => snapshot([]),
      now: () => 2_000,
      fg,
      onOpen: () => opened.push("details"),
    });
    const context = {
      publish: (region: unknown) => published.push(region),
      offset: () => context,
    };

    strip.render(80, context);
    strip.handleInput?.("\x1ba");

    expect(published).toEqual([]);
    expect(opened).toEqual([]);
  });
});
