import { describe, expect, it } from "vitest";
import {
  type SubagentMonitorRecord,
  createSubagentMonitor,
  renderSubagentMonitorDetail,
  SUBAGENT_MONITOR_HINT,
  SUBAGENT_MONITOR_READ_HINT,
  subagentMonitorOutput,
  type SubagentMonitorDeps,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { SelectListTheme } from "@synthryn/sypi-tui";

import type { Fg } from "./widget.ts";
/** Marker fg so assertions see exactly which maple token painted each span. */
const fg: Fg = (color, text) => `«${color}:${text}»`;
const untag = (s: string): string => s.replace(/«[^:]*:/g, "").replace(/»/g, "");
/** nf-fa chevron-right the tail prefixes tool actions with. */
const BULLET = String.fromCodePoint(0xf054);

function rec(over: Partial<SubagentMonitorRecord>): SubagentMonitorRecord {
  return {
    id: "agent-1",
    name: "coder",
    task: "refactor the manager module",
    status: "running",
    startedAt: 0,
    ...over,
  };
}

describe("renderSubagentMonitorDetail", () => {
  it("shows a coloured status head, the task, and (no activity yet) when empty", () => {
    const lines = renderSubagentMonitorDetail(
      rec({ tail: [], task: "refactor the manager" }),
      12_000,
      fg,
    );
    expect(lines[0]).toContain("«accent:"); // running → maple blue
    expect(untag(lines[0] ?? "")).toContain("coder");
    expect(untag(lines[0] ?? "")).toContain("running");
    expect(untag(lines[0] ?? "")).toContain("12s");
    expect(untag(lines[1] ?? "")).toContain("refactor the manager");
    expect(untag(lines.at(-1) ?? "")).toContain("no activity yet");
  });

  it("renders only the last N tail lines", () => {
    const tail = Array.from({ length: 12 }, (_, i) => `${BULLET} step ${i}`);
    const body = renderSubagentMonitorDetail(rec({ tail }), 0, fg).map(untag).join("\n");
    expect(body).toContain("step 11");
    expect(body).not.toContain("step 0"); // capped to the last 8
  });

  it("keeps canceled distinct from failed in the detail header", () => {
    const lines = renderSubagentMonitorDetail(
      rec({ status: "canceled", finishedAt: 5_000, tail: [] }),
      6_000,
      fg,
    );
    expect(lines[0]).toContain("«dim:");
    expect(untag(lines[0] ?? "")).toContain("canceled");
  });

  it("shows a settings summary row between the task and the tail when given one", () => {
    const summary = "model anthropic/claude-sonnet-5 · effort high · 3 tools · built-in";
    const lines = renderSubagentMonitorDetail(rec({ tail: ["step 0"] }), 0, fg, summary).map(untag);
    expect(lines[1]).toContain("refactor the manager"); // task
    expect(lines[2]).toBe(summary); // settings row before the tail
    expect(lines.at(-1)).toContain("step 0");
  });

  it("omits the settings row when the summary is absent or empty", () => {
    expect(renderSubagentMonitorDetail(rec({ tail: ["step 0"] }), 0, fg).map(untag)).not.toContain(
      "model anthropic/claude-sonnet-5 · effort high · 3 tools · built-in",
    );
    const empty = renderSubagentMonitorDetail(rec({ tail: ["step 0"] }), 0, fg, "").map(untag);
    expect(empty[2]).toContain("step 0"); // no blank settings row inserted
  });
});

describe("subagentMonitorOutput", () => {
  it("prefers the captured final answer", () => {
    expect(subagentMonitorOutput(rec({ status: "done", result: "the answer", tail: ["x"] }))).toBe(
      "the answer",
    );
  });
  it("falls back to the activity tail, then a placeholder", () => {
    expect(subagentMonitorOutput(rec({ tail: ["a", "b"] }))).toBe("a\nb");
    expect(subagentMonitorOutput(rec({ tail: [] }))).toBe("(no output yet)");
    expect(subagentMonitorOutput(rec({}))).toBe("(no output yet)");
  });
});

describe("createSubagentMonitor", () => {
  const theme: SelectListTheme = {
    selectedPrefix: (t) => t,
    selectedText: (t) => t,
    description: (t) => t,
    scrollInfo: (t) => t,
    noMatch: (t) => t,
  };

  function build(
    records: SubagentMonitorRecord[],
    over: Partial<SubagentMonitorDeps> = {},
  ): { comp: ReturnType<typeof createSubagentMonitor>; cancels: string[] } {
    const cancels: string[] = [];
    const store = new Map(records.map((r) => [r.id, r]));
    const comp = createSubagentMonitor({
      records,
      status: (id) => store.get(id),
      now: () => 5_000,
      cancel: (id) => cancels.push(id),
      fg,
      listTheme: theme,
      requestRender: () => {},
      done: () => {},
      ...over,
    });
    return { comp, cancels };
  }

  it("renders the list, a separator, the selected detail, and the hint", () => {
    const { comp } = build([
      rec({ id: "a", name: "alpha" }),
      rec({ id: "b", name: "bravo", status: "done" }),
    ]);
    const lines = comp.render(200).map(untag);
    expect(lines.join("\n")).toContain("alpha");
    expect(lines.at(-1)).toBe(SUBAGENT_MONITOR_HINT);
    comp.dispose();
  });

  it("leads the monitor with the current persona and honest activity metadata", () => {
    const { comp } = build([rec({ latestActivity: "calling rg", toolCalls: 3 })], {
      currentPersona: () => "planner",
    });
    const lines = comp.render(200).map(untag);
    expect(lines[0]).toBe("you · planner");
    expect(lines.join("\n")).toContain("activity  calling rg · 3 tool calls");
    comp.dispose();
  });

  it("renders an actionable empty state", () => {
    const { comp } = build([]);
    const body = comp.render(80).map(untag).join("\n");
    expect(body).toContain("no subagents this session");
    expect(body).toContain("start background work from /agents");
    comp.dispose();
  });

  it("uses one selection for mouse focus and click drill-in", () => {
    const { comp } = build([
      rec({ id: "a", name: "alpha", result: "alpha output" }),
      rec({ id: "b", name: "bravo", result: "bravo output" }),
    ]);
    comp.mouseTarget?.hover(1);
    expect(comp.render(80).map(untag).join("\n")).toContain("bravo");
    comp.mouseTarget?.activate(1);
    const read = comp.render(80).map(untag);
    expect(read.join("\n")).toContain("bravo output");
    expect(read.at(-1)).toBe(SUBAGENT_MONITOR_READ_HINT);
    comp.dispose();
  });

  it("shows the hovered agent's settings summary from the seam", () => {
    const { comp } = build([rec({ id: "a", name: "alpha" })], {
      settings: (name) =>
        name === "alpha" ? "model x · effort high · 2 tools · built-in" : undefined,
    });
    expect(comp.render(200).map(untag).join("\n")).toContain(
      "model x · effort high · 2 tools · built-in",
    );
    comp.dispose();
  });

  it("keeps a finished run listed with a distinct done status", () => {
    const { comp } = build([rec({ id: "a", name: "alpha", status: "done", result: "the answer" })]);
    const lines = comp.render(200).map(untag);
    expect(lines.join("\n")).toContain("alpha"); // still in the list
    expect(lines.join("\n")).toContain("done"); // distinct settled status label
    comp.dispose();
  });

  it("merges / prunes a finished agent from the board via the seams", async () => {
    const merges: string[] = [];
    const prunes: string[] = [];
    const { comp } = build([rec({ id: "a", status: "done" })], {
      merge: async (id) => {
        merges.push(id);
        return { ok: true };
      },
      prune: async (id) => {
        prunes.push(id);
        return { ok: true };
      },
    });
    comp.handleInput?.("m");
    expect(merges).toEqual(["a"]);
    await Promise.resolve();
    expect(comp.render(200).map(untag).join("\n")).toContain("merged");
    comp.handleInput?.("p");
    expect(prunes).toEqual(["a"]);
    await Promise.resolve();
    expect(comp.render(200).map(untag).join("\n")).toContain("pruned");
    comp.dispose();
  });

  it("never merges / prunes a running agent, and reports why", () => {
    const merges: string[] = [];
    const { comp } = build([rec({ id: "a", status: "running" })], {
      merge: async (id) => {
        merges.push(id);
        return { ok: true };
      },
    });
    comp.handleInput?.("m");
    expect(merges).toEqual([]); // guarded off before the seam
    expect(comp.render(200).map(untag).join("\n")).toContain("still running");
    comp.dispose();
  });

  it("aborts a running selection on x, but never a finished one", () => {
    const running = build([rec({ id: "a", status: "running" })]);
    running.comp.handleInput?.("x");
    expect(running.cancels).toEqual(["a"]);
    running.comp.dispose();

    const finished = build([rec({ id: "a", status: "done" })]);
    finished.comp.handleInput?.("x");
    expect(finished.cancels).toEqual([]);
    finished.comp.dispose();
  });

  it("enter opens a scrollable read-mode output pane; esc returns to the list", () => {
    const result = Array.from({ length: 20 }, (_, i) => `out-line-${i}`).join("\n");
    const { comp } = build([rec({ id: "a", name: "alpha", status: "done", result })]);
    expect(comp.render(80).map(untag).at(-1)).toBe(SUBAGENT_MONITOR_HINT); // list mode
    comp.handleInput?.("\r"); // enter → read mode
    const read = comp.render(80).map(untag);
    expect(read.at(-1)).toBe(SUBAGENT_MONITOR_READ_HINT);
    expect(read.join("\n")).toContain("out-line-0"); // top of the output
    expect(read.some((l) => l.includes("lines 1-16 / 20"))).toBe(true);
    expect(read.join("\n")).not.toContain("out-line-19"); // below the 16-row window
    comp.handleInput?.("\u001b"); // esc → back to the list
    expect(comp.render(80).map(untag).at(-1)).toBe(SUBAGENT_MONITOR_HINT);
    comp.dispose();
  });

  it("page-down scrolls read mode to the bottom, clamped to range", () => {
    const result = Array.from({ length: 20 }, (_, i) => `out-line-${i}`).join("\n");
    const { comp } = build([rec({ id: "a", status: "done", result })]);
    comp.handleInput?.("\r"); // read mode
    comp.handleInput?.("\u001b[6~"); // page down → clamps to bottom (offset 4)
    const read = comp.render(80).map(untag);
    expect(read.join("\n")).toContain("out-line-19"); // bottom now visible
    expect(read.join("\n")).not.toContain("out-line-0"); // top scrolled away
    expect(read.some((l) => l.includes("lines 5-20 / 20"))).toBe(true);
    comp.dispose();
  });
});
