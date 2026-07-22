import { describe, expect, it } from "vitest";
import type { SelectListTheme } from "@earendil-works/pi-tui";
import type { AgentDef } from "./agentdefs.ts";
import {
  agentOutputText,
  createDrilldown,
  DRILL_HINT,
  type DrilldownDeps,
  extractTailLines,
  READ_HINT,
  renderAgentDetail,
} from "./drilldown.ts";
import { AgentManager, type AgentRecord, type ManagerDeps } from "./manager.ts";
import type { Fg } from "./widget.ts";

/** Marker fg so assertions see exactly which maple token painted each span. */
const fg: Fg = (color, text) => `«${color}:${text}»`;
const untag = (s: string): string => s.replace(/«[^:]*:/g, "").replace(/»/g, "");
/** nf-fa chevron-right the tail prefixes tool actions with. */
const BULLET = String.fromCodePoint(0xf054);

function rec(over: Partial<AgentRecord>): AgentRecord {
  return {
    id: "agent-1",
    name: "coder",
    task: "refactor the manager module",
    worktree: "/wt/agent-1",
    status: "running",
    summary: "working",
    startedAt: 0,
    ...over,
  };
}

const DEF: AgentDef = { name: "coder", description: "d", prompt: "p" };

function managerDeps(over: Partial<ManagerDeps>): ManagerDeps {
  return {
    repoRoot: "/repo",
    worktreeRoot: "/wt",
    git: async () => {},
    launch: () => ({ wait: new Promise<{ ok: boolean }>(() => {}), cancel: () => {} }),
    summarize: async () => "working",
    now: () => 1_000,
    idFor: (n) => `agent-${n + 1}`,
    onChange: () => {},
    ...over,
  };
}

/** A child `message_end` JSON line wrapping the given assistant content blocks. */
const line = (content: unknown[]): string =>
  JSON.stringify({ type: "message_end", message: { role: "assistant", content } });

describe("extractTailLines", () => {
  it("turns a tool call into a bulleted name + target", () => {
    const out = extractTailLines(
      line([{ type: "toolCall", id: "1", name: "read", arguments: { path: "core/x.ts" } }]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain(BULLET);
    expect(out[0]).toContain("read");
    expect(out[0]).toContain("core/x.ts");
  });

  it("emits assistant text and skips thinking / unknown blocks", () => {
    const out = extractTailLines(
      line([
        { type: "text", text: "Editing renderPill now" },
        { type: "thinking", thinking: "secret" },
        { type: "image", data: "..." },
      ]),
    );
    expect(out).toEqual(["Editing renderPill now"]);
  });

  it("preserves block order", () => {
    const out = extractTailLines(
      line([
        { type: "toolCall", id: "1", name: "bash", arguments: { command: "npm test" } },
        { type: "text", text: "done" },
      ]),
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("bash");
    expect(out[0]).toContain("npm test");
    expect(out[1]).toBe("done");
  });

  it("falls back to just the name when no target argument is present", () => {
    const out = extractTailLines(line([{ type: "toolCall", id: "1", name: "ls", arguments: {} }]));
    expect(out).toEqual([`${BULLET} ls`]);
  });

  it("flattens whitespace and caps long text", () => {
    expect(extractTailLines(line([{ type: "text", text: "a\n\n  b   c" }]))).toEqual(["a b c"]);
    const long = extractTailLines(line([{ type: "text", text: "x".repeat(200) }]));
    expect((long[0] ?? "").length).toBeLessThanOrEqual(100);
    expect(long[0] ?? "").toMatch(/…$/);
  });

  it("returns [] for non-assistant, non-message_end, and malformed lines", () => {
    expect(
      extractTailLines(
        JSON.stringify({ type: "message_end", message: { role: "user", content: [] } }),
      ),
    ).toEqual([]);
    expect(extractTailLines(JSON.stringify({ type: "message_start" }))).toEqual([]);
    expect(extractTailLines("not json")).toEqual([]);
    expect(extractTailLines("")).toEqual([]);
  });
});

describe("renderAgentDetail", () => {
  it("shows a coloured status head, the task, and (no activity yet) when empty", () => {
    const lines = renderAgentDetail(rec({ tail: [], task: "refactor the manager" }), 12_000, fg);
    expect(lines[0]).toContain("«accent:"); // running → maple blue
    expect(untag(lines[0] ?? "")).toContain("coder");
    expect(untag(lines[0] ?? "")).toContain("running");
    expect(untag(lines[0] ?? "")).toContain("12s");
    expect(untag(lines[1] ?? "")).toContain("refactor the manager");
    expect(untag(lines.at(-1) ?? "")).toContain("no activity yet");
  });

  it("renders only the last N tail lines", () => {
    const tail = Array.from({ length: 12 }, (_, i) => `${BULLET} step ${i}`);
    const body = renderAgentDetail(rec({ tail }), 0, fg).map(untag).join("\n");
    expect(body).toContain("step 11");
    expect(body).not.toContain("step 0"); // capped to the last 8
  });

  it("shows a settings summary row between the task and the tail when given one", () => {
    const summary = "model anthropic/claude-sonnet-5 · effort high · 3 tools · built-in";
    const lines = renderAgentDetail(rec({ tail: ["step 0"] }), 0, fg, summary).map(untag);
    expect(lines[1]).toContain("refactor the manager"); // task
    expect(lines[2]).toBe(summary); // settings row before the tail
    expect(lines.at(-1)).toContain("step 0");
  });

  it("omits the settings row when the summary is absent or empty", () => {
    expect(renderAgentDetail(rec({ tail: ["step 0"] }), 0, fg).map(untag)).not.toContain(
      "model anthropic/claude-sonnet-5 · effort high · 3 tools · built-in",
    );
    const empty = renderAgentDetail(rec({ tail: ["step 0"] }), 0, fg, "").map(untag);
    expect(empty[2]).toContain("step 0"); // no blank settings row inserted
  });
});

describe("agentOutputText", () => {
  it("prefers the captured final answer", () => {
    expect(agentOutputText(rec({ status: "done", result: "the answer", tail: ["x"] }))).toBe(
      "the answer",
    );
  });
  it("falls back to the activity tail, then a placeholder", () => {
    expect(agentOutputText(rec({ tail: ["a", "b"] }))).toBe("a\nb");
    expect(agentOutputText(rec({ tail: [] }))).toBe("(no output yet)");
    expect(agentOutputText(rec({}))).toBe("(no output yet)");
  });
});

describe("createDrilldown", () => {
  const theme: SelectListTheme = {
    selectedPrefix: (t) => t,
    selectedText: (t) => t,
    description: (t) => t,
    scrollInfo: (t) => t,
    noMatch: (t) => t,
  };

  function build(
    records: AgentRecord[],
    over: Partial<DrilldownDeps> = {},
  ): { comp: ReturnType<typeof createDrilldown>; cancels: string[] } {
    const cancels: string[] = [];
    const store = new Map(records.map((r) => [r.id, r]));
    const comp = createDrilldown({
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
    expect(lines.at(-1)).toBe(DRILL_HINT);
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
    const { comp } = build([rec({ id: "a", status: "done", isolated: true })], {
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
    expect(comp.render(80).map(untag).at(-1)).toBe(DRILL_HINT); // list mode
    comp.handleInput?.("\r"); // enter → read mode
    const read = comp.render(80).map(untag);
    expect(read.at(-1)).toBe(READ_HINT);
    expect(read.join("\n")).toContain("out-line-0"); // top of the output
    expect(read.some((l) => l.includes("lines 1-16 / 20"))).toBe(true);
    expect(read.join("\n")).not.toContain("out-line-19"); // below the 16-row window
    comp.handleInput?.("\u001b"); // esc → back to the list
    expect(comp.render(80).map(untag).at(-1)).toBe(DRILL_HINT);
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

describe("AgentManager — abort + tail", () => {
  it("appendTail accumulates lines and caps the buffer", async () => {
    const mgr = new AgentManager(managerDeps({}));
    const r = await mgr.spawn(DEF, "task");
    mgr.appendTail(r.id, ["a", "b"]);
    mgr.appendTail(r.id, ["c"]);
    expect(mgr.status(r.id)?.tail).toEqual(["a", "b", "c"]);
    mgr.appendTail(
      r.id,
      Array.from({ length: 60 }, (_, i) => `x${i}`),
    );
    expect((mgr.status(r.id)?.tail ?? []).length).toBe(40);
  });

  it("wires the launcher's onTail into the record tail", async () => {
    let feed: ((lines: readonly string[]) => void) | undefined;
    const mgr = new AgentManager(
      managerDeps({
        launch: (_r, _d, onTail) => {
          feed = onTail;
          return { wait: new Promise<{ ok: boolean }>(() => {}), cancel: () => {} };
        },
      }),
    );
    const r = await mgr.spawn(DEF, "t");
    feed?.([`${BULLET} read x`]);
    expect(mgr.status(r.id)?.tail).toEqual([`${BULLET} read x`]);
  });

  it("keeps a settled run in recent history after a prune clears the live record", async () => {
    let settle: ((v: { ok: boolean; result?: string }) => void) | undefined;
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean; result?: string }>((res) => {
            settle = res;
          }),
          cancel: () => {},
        }),
        pruneWorktree: async () => {},
      }),
    );
    const r = await mgr.spawn(DEF, "t");
    settle?.({ ok: true, result: "final answer" });
    await Promise.resolve();
    await Promise.resolve();
    expect(mgr.status(r.id)?.status).toBe("done");
    expect(mgr.history().map((h) => h.id)).toContain(r.id);

    await mgr.prune(r.id);
    expect(mgr.status(r.id)).toBeUndefined(); // gone from the live set
    expect(mgr.history().map((h) => h.id)).toContain(r.id); // still in history
    expect(mgr.historyEntry(r.id)?.result).toBe("final answer"); // result reachable
  });

  it("cancel kills the child, which then settles the agent as failed", async () => {
    let settle: ((v: { ok: boolean }) => void) | undefined;
    let killed = false;
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean }>((res) => {
            settle = res;
          }),
          cancel: () => {
            killed = true;
            settle?.({ ok: false });
          },
        }),
      }),
    );
    const r = await mgr.spawn(DEF, "t");
    expect(mgr.status(r.id)?.status).toBe("running");
    mgr.cancel(r.id);
    expect(killed).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(mgr.status(r.id)?.status).toBe("failed");
  });
});
