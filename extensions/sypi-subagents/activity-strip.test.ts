import { describe, expect, it } from "vitest";
import type { AgentActivitySnapshot, AgentRecord } from "../../core/subagents/index.ts";
import { createActivityStrip, renderActivityStrip } from "./activity-strip.ts";
import type { Fg } from "./widget.ts";
import { visibleWidth } from "../../core/width.ts";

const fg: Fg = (_color, text) => text;

function record(over: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: "agent-1",
    name: "reviewer",
    task: "review authentication boundaries",
    worktree: "/repo",
    status: "running",
    summary: "reading another file",
    startedAt: 1_000,
    ...over,
  };
}

function snapshot(active: readonly AgentRecord[]): AgentActivitySnapshot {
  return { active, current: active, timeline: active };
}

describe("renderActivityStrip", () => {
  it("uses stable task intent instead of volatile activity summary", () => {
    const lines = renderActivityStrip(snapshot([record()]), 6_000, fg, 80);
    const body = lines.join("\n");
    expect(body).toContain("review authentication boundaries");
    expect(body).not.toContain("reading another file");
    expect(body).toContain("running · 5s");
    expect(body).toContain("alt+a details");
  });

  it("is empty without active agents and ignores settled timeline entries", () => {
    const done = record({ status: "done" });
    expect(
      renderActivityStrip({ active: [], current: [done], timeline: [done] }, 0, fg, 80),
    ).toEqual([]);
  });

  it("stays bounded and preserves an inline drill-in hint at narrow widths", () => {
    const active = Array.from({ length: 5 }, (_, index) =>
      record({ id: `agent-${index}`, name: `worker-${index}` }),
    );
    const lines = renderActivityStrip(snapshot(active), 2_000, fg, 20);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("alt+a open");
    expect(lines.at(-1)).toContain("+3 more");
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("reads a fresh manager snapshot on every render", () => {
    let active: readonly AgentRecord[] = [record()];
    const strip = createActivityStrip({ snapshot: () => snapshot(active), now: () => 2_000, fg });
    expect(strip.render(80).join("\n")).toContain("reviewer");
    active = [];
    expect(strip.render(80)).toEqual([]);
  });
});
