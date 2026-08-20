import { describe, expect, it } from "vitest";
import {
  spinnerFrame,
  type SubagentAgentDef as AgentDef,
  type SubagentAgentRecord as AgentRecord,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type AgentSettingsInput,
  agentSettingsSummary,
  type Fg,
  formatElapsed,
  formatToolList,
  hasActive,
  hasRecentFinished,
  renderAgentSettings,
  renderWidget,
} from "./widget.ts";

/** Marker style: «token:text» so assertions can see exactly what was painted. */
const fg: Fg = (color, text) => `«${color}:${text}»`;
/** Strip the markers to read the plain painted content back. */
const untag = (s: string): string => s.replace(/«[^:]*:/g, "").replace(/»/g, "");

function rec(over: Partial<AgentRecord>): AgentRecord {
  return {
    id: "agent-1",
    name: "coder",
    task: "do the thing",
    worktree: "/w/agent-1",
    status: "running",
    summary: "working",
    startedAt: 0,
    ...over,
  };
}

describe("formatElapsed", () => {
  it("seconds under a minute", () => expect(formatElapsed(12_000)).toBe("12s"));
  it("minutes + zero-padded seconds", () => expect(formatElapsed(125_000)).toBe("2m 05s"));
  it("hours + zero-padded minutes", () => expect(formatElapsed(3_660_000)).toBe("1h 01m"));
  it("clamps negative to 0s", () => expect(formatElapsed(-5_000)).toBe("0s"));
});

describe("renderWidget", () => {
  it("is empty when nothing is active", () => {
    expect(renderWidget([], 0, fg)).toEqual([]);
    expect(
      renderWidget(
        [rec({ status: "done" }), rec({ status: "failed" }), rec({ status: "canceled" })],
        0,
        fg,
      ),
    ).toEqual([]);
  });

  it("renders one row per active agent with glyph, name, label, elapsed, summary", () => {
    const lines = renderWidget([rec({ name: "coder", summary: "editing manager.ts" })], 12_000, fg);
    expect(lines).toHaveLength(1);
    const line = lines[0] ?? "";
    expect(line).toContain("«accent:"); // running → maple blue token
    expect(untag(line)).toContain("coder");
    expect(untag(line)).toContain("running");
    expect(untag(line)).toContain("12s");
    expect(untag(line)).toContain("editing manager.ts");
  });

  it("appends the tool-call count once the child has made one", () => {
    const line = renderWidget([rec({ toolCalls: 8 })], 12_000, fg)[0] ?? "";
    expect(untag(line)).toContain("12s");
    expect(untag(line)).toContain("8"); // count next to elapsed
    // The tool glyph must be a Nerd Font private-use codepoint, not a dingbat.
    const glyph = Array.from(untag(line)).find((c) => {
      const cp = c.codePointAt(0) ?? 0;
      return cp >= 0xe000 && cp <= 0xf8ff;
    });
    expect(glyph).toBeDefined();
  });

  it("omits the tool count until the child has called a tool", () => {
    const zero = untag(renderWidget([rec({ toolCalls: 0 })], 12_000, fg)[0] ?? "");
    const unset = untag(renderWidget([rec({})], 12_000, fg)[0] ?? "");
    // No trailing count separator beyond the label · elapsed pair.
    expect(zero).toBe(unset);
  });

  it("shows only active agents, dropping done/failed", () => {
    const lines = renderWidget(
      [
        rec({ id: "a", name: "alpha", status: "running" }),
        rec({ id: "b", name: "bravo", status: "done" }),
        rec({ id: "c", name: "charlie", status: "needs-approval" }),
        rec({ id: "d", name: "delta", status: "failed" }),
        rec({ id: "e", name: "echo", status: "canceled" }),
      ],
      0,
      fg,
    );
    const body = lines.map(untag).join("\n");
    expect(lines).toHaveLength(2);
    expect(body).toContain("alpha");
    expect(body).toContain("charlie");
    expect(body).not.toContain("bravo");
    expect(body).not.toContain("delta");
    expect(body).not.toContain("echo");
  });

  it("paints needs-approval peach with the triangle glyph, running blue with the spinner", () => {
    const [runLine, approveLine] = renderWidget(
      [
        rec({ id: "a", name: "alpha", status: "running" }),
        rec({ id: "c", name: "charlie", status: "needs-approval" }),
      ],
      0,
      fg,
    );
    expect(runLine).toContain("«accent:");
    expect(runLine).toContain(spinnerFrame(0)); // running -> live spinner frame
    expect(approveLine).toContain("«syntaxType:");
    expect(approveLine).toContain(""); // nf-fa-exclamation-triangle
    expect(untag(approveLine ?? "")).toContain("needs you");
  });

  it("collapses rows past the cap into a +N more line", () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      rec({ id: `a${i}`, name: `agent-${i}`, status: "running" }),
    );
    const lines = renderWidget(many, 0, fg);
    expect(lines).toHaveLength(6); // 5 rows + overflow
    expect(untag(lines[5] ?? "")).toContain("+3 more");
  });

  it("aligns names to a common column", () => {
    const lines = renderWidget(
      [
        rec({ id: "a", name: "x", status: "running" }),
        rec({ id: "b", name: "longname", status: "running" }),
      ],
      0,
      fg,
    );
    // The short name aligns to the widest; progressList pads after the coloured
    // `glyph name` label, so the fill trails the name span rather than sitting
    // inside its colour.
    expect(lines[0]).toContain(`«accent:x»${" ".repeat(7)}`);
  });

  it("uses only Nerd Font PUA glyphs — no emoji or dingbats", () => {
    const body = renderWidget(
      [rec({ id: "a", status: "running" }), rec({ id: "b", status: "needs-approval" })],
      0,
      fg,
    ).join("");
    // Banned dingbats/geometric shapes, built by codepoint so THIS source stays
    // ASCII and itself passes the glyph-policy scan (test/glyphs.test.ts):
    // circle U+25C7/6, check U+2713, ballot-x U+2717, diamond-dot U+25C8.
    for (const cp of [0x25c7, 0x25c6, 0x2713, 0x2717, 0x25c8]) {
      expect(body).not.toContain(String.fromCodePoint(cp));
    }
    // Every non-ASCII, non-middot glyph must sit in the Private Use Area — save
    // the running spinner, whose shared frames are Braille cells (U+2800-28FF,
    // a Nerd-Font-independent block the glyph policy permits, not a dingbat).
    const offenders = Array.from(body.replace(/«[^:]*:|»/g, "")).filter((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      const braille = cp >= 0x2800 && cp <= 0x28ff;
      const pua = cp >= 0xe000 && cp <= 0xf8ff;
      return cp > 0x7f && ch !== "·" && !braille && !pua;
    });
    expect(offenders).toEqual([]);
  });
});

describe("hasActive", () => {
  it("true when a running or needs-approval agent exists", () => {
    expect(hasActive([rec({ status: "running" })])).toBe(true);
    expect(hasActive([rec({ status: "needs-approval" })])).toBe(true);
  });
  it("false when every agent is done/failed or the list is empty", () => {
    expect(hasActive([])).toBe(false);
    expect(
      hasActive([rec({ status: "done" }), rec({ status: "failed" }), rec({ status: "canceled" })]),
    ).toBe(false);
  });
});

describe("renderWidget — recently-finished agents", () => {
  it("renders canceled with a dim ban status instead of failure", () => {
    const lines = renderWidget(
      [rec({ status: "canceled", startedAt: 0, finishedAt: 10_000 })],
      12_000,
      fg,
    );
    const line = lines[0] ?? "";
    expect(line).toContain("«dim:");
    expect(untag(line)).toContain("canceled");
    expect(untag(line)).toContain("");
  });

  it("keeps a just-finished agent visible with its frozen run duration", () => {
    const now = 100_000;
    const lines = renderWidget(
      [rec({ id: "d", name: "done1", status: "done", startedAt: 40_000, finishedAt: 90_000 })],
      now,
      fg,
    );
    expect(lines).toHaveLength(1);
    const line = untag(lines[0] ?? "");
    expect(line).toContain("done1");
    expect(line).toContain("done");
    expect(line).toContain("50s"); // finishedAt - startedAt, NOT now - startedAt (60s)
    expect(line).not.toContain("1m 00s");
  });

  it("drops a finished agent once its 60s linger window has passed", () => {
    const lines = renderWidget(
      [rec({ id: "d", status: "done", startedAt: 0, finishedAt: 100_000 })],
      200_000, // 100s after it finished — past the window
      fg,
    );
    expect(lines).toEqual([]);
  });

  it("orders active agents ahead of recently-finished ones", () => {
    const now = 10_000;
    const lines = renderWidget(
      [
        rec({ id: "d", name: "donezo", status: "done", startedAt: 0, finishedAt: 9_000 }),
        rec({ id: "r", name: "runner", status: "running", startedAt: 0 }),
      ],
      now,
      fg,
    );
    expect(lines).toHaveLength(2);
    expect(untag(lines[0] ?? "")).toContain("runner"); // active first
    expect(untag(lines[1] ?? "")).toContain("donezo");
  });
});

describe("hasRecentFinished", () => {
  it("true only for a settled agent still inside its linger window", () => {
    expect(hasRecentFinished([rec({ status: "done", finishedAt: 9_000 })], 10_000)).toBe(true);
    expect(hasRecentFinished([rec({ status: "done", finishedAt: 0 })], 100_000)).toBe(false);
    expect(hasRecentFinished([rec({ status: "running" })], 10_000)).toBe(false);
    expect(hasRecentFinished([rec({ status: "done" })], 10_000)).toBe(false); // no finishedAt
  });

  it("honours a caller-supplied TTL (profile subagents.widget.finishedTtlS)", () => {
    const done = rec({ status: "done", finishedAt: 0 });
    expect(hasRecentFinished([done], 30_000, 60_000)).toBe(true);
    expect(hasRecentFinished([done], 30_000, 10_000)).toBe(false);
  });
});

describe("renderWidget — configurable finished linger", () => {
  it("honours a custom finishedTtlMs", () => {
    const done = rec({ status: "done", startedAt: 0, finishedAt: 100_000 });
    expect(renderWidget([done], 130_000, fg, { finishedTtlMs: 20_000 })).toEqual([]);
    expect(renderWidget([done], 130_000, fg, { finishedTtlMs: 60_000 })).toHaveLength(1);
  });

  it("holdFinished keeps a finished row past any TTL until its record is cleared", () => {
    const done = rec({ status: "done", startedAt: 0, finishedAt: 0 });
    const lines = renderWidget([done], 10_000_000, fg, {
      finishedTtlMs: 1_000,
      holdFinished: true,
    });
    expect(lines).toHaveLength(1);
    expect(untag(lines[0] ?? "")).toContain("done");
  });

  it("hold never resurrects a settled record with no finishedAt stamp", () => {
    expect(renderWidget([rec({ status: "done" })], 0, fg, { holdFinished: true })).toEqual([]);
  });
});

const settingsInput = (over: Partial<AgentSettingsInput> = {}): AgentSettingsInput => ({
  source: "built-in",
  tools: ["read", "grep", "edit"],
  unknownTools: [],
  modelRef: "anthropic/claude-sonnet-5",
  effective: "",
  ...over,
});

const def = (over: Partial<AgentDef> = {}): AgentDef => ({
  name: "reviewer",
  description: "d",
  prompt: "p",
  ...over,
});

describe("formatToolList", () => {
  it("joins names and collapses the overflow to +N", () => {
    expect(formatToolList([])).toBe("(none)");
    expect(formatToolList(["read", "grep"])).toBe("read, grep");
    expect(formatToolList(["a", "b", "c", "d", "e", "f", "g", "h"])).toBe("a, b, c, d, e, f +2");
  });
});

describe("renderAgentSettings", () => {
  it("renders model, tools, effort, and source rows", () => {
    const lines = renderAgentSettings(def({ effort: "high" }), settingsInput(), fg).map(untag);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("model  anthropic/claude-sonnet-5 · ready");
    expect(lines[1]).toBe("tools  read, grep, edit");
    expect(lines[2]).toBe("effort high");
    expect(lines[3]).toBe("source built-in");
  });

  it("shows (inherit) with no ref and (default) with no effort", () => {
    const lines = renderAgentSettings(def(), settingsInput({ modelRef: "" }), fg).map(untag);
    expect(lines[0]).toBe("model  (inherit)");
    expect(lines[2]).toBe("effort (default)");
  });

  it("shows wants → effective when auth/quota degrade the model", () => {
    const lines = renderAgentSettings(
      def(),
      settingsInput({ effective: "openrouter/deepseek-v4-flash" }),
      fg,
    ).map(untag);
    expect(lines[0]).toBe("model  anthropic/claude-sonnet-5 → openrouter/deepseek-v4-flash");
  });

  it("names 'no authed provider' plainly, never a bare status word", () => {
    const lines = renderAgentSettings(
      def(),
      settingsInput({ effective: "no authed provider" }),
      fg,
    ).map(untag);
    expect(lines[0]).toBe("model  anthropic/claude-sonnet-5 → no authed provider");
  });

  it("wraps a long model line onto continuation lines instead of clipping it", () => {
    const lines = renderAgentSettings(
      def(),
      settingsInput({ effective: "openrouter/deepseek-v4-flash · effort medium" }),
      fg,
      40,
    ).map(untag);
    // The value wraps at word boundaries within the 40-col width; collapse the
    // wrap whitespace back to single spaces and the full wants → effective text
    // survives verbatim — nothing clipped, no ellipsis.
    const flat = lines.join(" ").replace(/\s+/g, " ").trim();
    expect(flat).toBe(
      "model anthropic/claude-sonnet-5 → openrouter/deepseek-v4-flash · effort medium tools read, grep, edit effort (default) source built-in",
    );
    expect(lines.length).toBeGreaterThan(4); // the model value took extra rows
    expect(lines.every((l) => l.length <= 40)).toBe(true);
    expect(lines.some((l) => l.includes("…"))).toBe(false);
  });

  it("flags tools missing from the live registry", () => {
    const lines = renderAgentSettings(
      def(),
      settingsInput({ tools: ["read", "bogus"], unknownTools: ["bogus"] }),
      fg,
    ).map(untag);
    expect(lines[1]).toBe("tools  read, bogus · unknown: bogus");
  });

  it("paints every row with the dim token", () => {
    for (const line of renderAgentSettings(def({ effort: "low" }), settingsInput(), fg)) {
      expect(line).toContain("«dim:");
    }
  });
});

describe("agentSettingsSummary", () => {
  it("condenses model, effort, tool count, and source to one row", () => {
    expect(agentSettingsSummary(def({ effort: "high" }), settingsInput())).toBe(
      "model anthropic/claude-sonnet-5 · effort high · 3 tools · built-in",
    );
  });

  it("uses inherit/default fallbacks", () => {
    expect(
      agentSettingsSummary(def(), settingsInput({ modelRef: "", tools: [], source: "user" })),
    ).toBe("model (inherit) · effort default · 0 tools · user");
  });

  it("shows wants → effective when the model degrades", () => {
    expect(
      agentSettingsSummary(
        def({ effort: "high" }),
        settingsInput({ effective: "no authed provider" }),
      ),
    ).toBe(
      "model anthropic/claude-sonnet-5 → no authed provider · effort high · 3 tools · built-in",
    );
  });
});
