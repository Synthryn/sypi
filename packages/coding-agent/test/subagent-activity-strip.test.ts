import { describe, expect, it } from "vitest";
import {
  canOpenSubagentActivity,
  createSubagentActivitySnapshot,
  createSubagentActivityStrip,
  isSubagentActivityShortcut,
  renderSubagentActivityStrip,
  type SubagentActivityRecord,
  type SubagentActivitySnapshot,
  type SubagentActivitySourceRecord,
} from "../src/index.ts";
import { visibleWidth, type RenderedRegion } from "@synthryn/sypi-tui";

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

function source(over: Partial<SubagentActivitySourceRecord> = {}): SubagentActivitySourceRecord {
  return {
    id: "agent-1",
    name: "reviewer",
    task: "review authentication boundaries",
    status: "running",
    startedAt: 1_000,
    ...over,
  };
}

describe("subagent activity strip", () => {
  it("builds truthful current-persona activity with deterministic urgency and recency ordering", () => {
    const result = createSubagentActivitySnapshot({
      currentPersona: "planner",
      records: [
        source({ id: "settled", status: "done", finishedAt: 9_000 }),
        source({ id: "older", lastActivityAt: 4_000 }),
        source({ id: "approval", status: "needs-approval", lastActivityAt: 2_000 }),
        source({ id: "recent", lastActivityAt: 8_000, tool: "read", toolCalls: 3 }),
        source({ id: "canceled", status: "canceled", finishedAt: 10_000 }),
      ],
    });

    expect(result.currentPersona).toBe("planner");
    expect(result.timeline?.map((item) => item.id)).toEqual([
      "approval",
      "recent",
      "older",
      "canceled",
      "settled",
    ]);
    expect(result.active.map((item) => item.id)).toEqual(["approval", "recent", "older"]);
    expect(result.active[1]).toMatchObject({ tool: "read", toolCalls: 3 });
  });

  it("keeps canceled history distinct from failed history", () => {
    const lines = renderSubagentActivityStrip(
      snapshot([record({ status: "canceled", finishedAt: 5_000 })]),
      6_000,
      fg,
      80,
    );
    expect(lines.join("\n")).toContain("canceled · review authentication boundaries");
  });

  it("does not fabricate persona, tool, activity, or calls", () => {
    const result = createSubagentActivitySnapshot({
      currentPersona: "   ",
      records: [source({ id: "a" })],
    });

    expect(result.currentPersona).toBeUndefined();
    expect(result.active[0]).not.toHaveProperty("tool");
    expect(result.active[0]).not.toHaveProperty("latestActivity");
    expect(result.active[0]).not.toHaveProperty("toolCalls");
  });

  it("keeps ties stable by start time then child id", () => {
    const result = createSubagentActivitySnapshot({
      records: [
        source({ id: "z", startedAt: 1_000 }),
        source({ id: "a", startedAt: 1_000 }),
        source({ id: "later", startedAt: 2_000 }),
      ],
    });

    expect(result.timeline?.map((item) => item.id)).toEqual(["later", "a", "z"]);
  });

  it("uses stable task intent instead of volatile lifecycle metadata", () => {
    const lines = renderSubagentActivityStrip(snapshot([record()]), 6_000, fg, 80);
    const body = lines.join("\n");
    expect(body).toContain("review authentication boundaries");
    expect(body).toContain("running · review authentication boundaries · 5s");
    expect(body).toContain("alt+a details");
  });

  it("puts current activity and status ahead of the original task intent", () => {
    const lines = renderSubagentActivityStrip(
      snapshot([record({ latestActivity: "editing statusline state" })]),
      6_000,
      fg,
      80,
    );
    const body = lines.join("\n");
    expect(body).toContain("running · editing statusline state");
    expect(body).not.toContain("review authentication boundaries");
  });

  it("puts the foreground persona before active child activity", () => {
    const lines = renderSubagentActivityStrip(
      { currentPersona: "planner", active: [record()] },
      6_000,
      fg,
      120,
    );
    expect(lines[0]).toContain("you · planner · subagents");
  });

  it("is empty without active agents", () => {
    expect(renderSubagentActivityStrip(snapshot([]), 0, fg, 80)).toEqual([]);
    expect(canOpenSubagentActivity(snapshot([]))).toBe(false);
  });

  it("stays bounded and preserves an inline drill-in hint at narrow widths", () => {
    const active = Array.from({ length: 5 }, (_, index) => record({ name: `worker-${index}` }));
    const lines = renderSubagentActivityStrip(snapshot(active), 2_000, fg, 20);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("alt+a open");
    expect(lines.at(-1)).toContain("+3 more");
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("reads a fresh service snapshot on every render", () => {
    let active: readonly SubagentActivityRecord[] = [record()];
    const strip = createSubagentActivityStrip({
      snapshot: () => snapshot(active),
      now: () => 2_000,
      fg,
      onOpen: () => {},
    });
    expect(strip.render(80).join("\n")).toContain("reviewer");
    active = [];
    expect(strip.render(80)).toEqual([]);
  });

  it("opens details through one keyboard and rendered-pointer action", () => {
    const opened: string[] = [];
    const published: RenderedRegion[] = [];
    const strip = createSubagentActivityStrip({
      snapshot: () => snapshot([record()]),
      now: () => 2_000,
      fg,
      onOpen: () => opened.push("details"),
    });
    const context = {
      publish: (region: RenderedRegion) => {
        published.push(region);
      },
      offset: () => context,
    };

    strip.render(20, context);
    expect(published[0]).toEqual(expect.objectContaining({ clickOnly: true }));
    strip.handleInput?.("\x1ba");
    published[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(isSubagentActivityShortcut("\x1ba")).toBe(true);
    expect(opened).toEqual(["details", "details"]);
  });

  it("ignores a stale details click after active work finishes", () => {
    let active: readonly SubagentActivityRecord[] = [record()];
    const opened: string[] = [];
    const published: RenderedRegion[] = [];
    const strip = createSubagentActivityStrip({
      snapshot: () => snapshot(active),
      now: () => 2_000,
      fg,
      onOpen: () => opened.push("details"),
    });
    const context = {
      publish: (region: RenderedRegion): void => {
        published.push(region);
      },
      offset: () => context,
    };

    strip.render(80, context);
    active = [];
    published[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(opened).toEqual([]);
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
      publish: (region: unknown) => {
        published.push(region);
      },
      offset: () => context,
    };

    strip.render(80, context);
    strip.handleInput?.("\x1ba");

    expect(published).toEqual([]);
    expect(opened).toEqual([]);
  });
});
