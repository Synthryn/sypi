import { describe, expect, it } from "vitest";
import { activityPhrase, declaredActivities } from "../../core/tui/activity.ts";
import { visibleWidth } from "../../core/width.ts";
import { createHarness } from "../../test/harness.ts";
import extension, {
  describeTarget,
  diffBody,
  formatDuration,
  frameCard,
  langFromPath,
  parseDiffLine,
  readDurationMs,
  renderCallLine,
  renderCard,
  resultText,
  SKIP,
  SPLIT_MIN_WIDTH,
  stampStart,
  summarize,
  tokenize,
  type CardInput,
  type Fg,
} from "./index.ts";

/** Marker style: «token:text» so assertions can see exactly what was painted. */
const fg: Fg = (color, text) => `«${color}:${text}»`;
/** Strip the markers to read the plain painted content back. */
const untag = (s: string): string => s.replace(/«[^:]*:/g, "").replace(/»/g, "");
/** Identity colouring: exact-width assertions need unpainted lines. */
const plain: Fg = (_color, text) => text;

/** Status marks: the same Nerd Font pair renderCard paints (legal per glyph gate). */
const MARK_OK = ""; // nf-fa-check
const MARK_FAIL = ""; // nf-fa-times

function card(name: string, over: Partial<CardInput>, width = 80): string[] {
  const base: CardInput = {
    text: "",
    diff: undefined,
    target: "",
    isError: false,
    expanded: false,
    durationMs: undefined,
  };
  return renderCard(name, { ...base, ...over }, width, fg);
}

describe("renderCard: bordered card", () => {
  it("collapsed success is header + footer: mark, family colour, target, summary", () => {
    const lines = card("read", { text: "a\nb\nc", target: "core/x.ts" });
    expect(lines).toHaveLength(2);
    const header = lines[0] ?? "";
    expect(header).toContain("╭─");
    expect(header).toContain(`«success:${MARK_OK}»`);
    expect(header).toContain("«mdQuote:"); // read family = maple cyan token
    expect(untag(header)).toContain("core/x.ts");
    expect(untag(header)).toContain("3 lines");
    expect(untag(lines[1] ?? "")).toContain("ctrl+o for full output");
    expect(untag(lines[1] ?? "")).toContain("╰");
  });

  it("a failure adds one bordered dim-red detail line", () => {
    const lines = card("bash", {
      text: "boom happened\nexit code: 1",
      target: "npm test",
      isError: true,
    });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain(`«error:${MARK_FAIL}»`);
    expect(untag(lines[0] ?? "")).toContain("exit 1");
    expect(lines[1]).toContain("│");
    expect(untag(lines[1] ?? "")).toContain("boom happened");
  });

  it("shows the duration in the header when the seam stamped one", () => {
    // width 200: the marker fg inflates measured width, so give the header room
    const header = card("bash", { text: "ok", target: "npm test", durationMs: 300 }, 200)[0] ?? "";
    expect(untag(header)).toContain("· 0.3s");
  });

  it("omits the duration when no start was ever stamped", () => {
    const header = card("bash", { text: "ok", target: "npm test" })[0] ?? "";
    expect(untag(header)).not.toMatch(/\d+\.\ds/);
  });

  it("expands an edit diff into red/green lines inside the borders (unified, narrow)", () => {
    const lines = card("edit", {
      diff: "+ added\n- removed\n context",
      target: "a.ts",
      expanded: true,
    });
    expect(untag(lines[0] ?? "")).toContain("+1");
    const body = lines.join("\n");
    // sign + non-token content carry the kind's base colour (no whole-line nesting)
    expect(body).toContain("«toolDiffAdded:+»");
    expect(body).toContain("«toolDiffAdded:added»");
    expect(body).toContain("«toolDiffRemoved:-»");
    expect(body).toContain("«toolDiffRemoved:removed»");
    expect(body).toContain("«toolDiffContext:context»");
    // expanded → the footer border carries no ctrl+o hint
    expect(untag(lines[lines.length - 1] ?? "")).not.toContain("ctrl+o");
  });

  it("expands bash into the command then its output", () => {
    const body = card("bash", { text: "hello\nworld", target: "echo hi", expanded: true }).join(
      "\n",
    );
    expect(body).toContain("«dim:$ echo hi»");
    expect(body).toContain("«toolOutput:hello»");
  });

  it("collapses a 100-line success payload to exactly two lines (budget)", () => {
    const big = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    expect(card("bash", { text: big, target: "npm test" })).toHaveLength(2);
    expect(card("read", { text: big, target: "x.ts" })).toHaveLength(2);
  });

  it("expanded frames every payload line between the borders", () => {
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const lines = card("read", { text: big, target: "x.ts", expanded: true });
    expect(lines).toHaveLength(2 + 20);
    expect(untag(lines[20] ?? "")).toContain("line 19");
  });

  it("drops the hint when there is nothing more to show", () => {
    const lines = card("read", { text: "", target: "empty.ts" });
    expect(lines).toHaveLength(2);
    expect(untag(lines[1] ?? "")).not.toContain("ctrl+o");
  });
});

describe("frameCard: width discipline", () => {
  it("builds every line to exactly the given width (borders never wrap)", () => {
    const lines = frameCard("hdr", ["body line"], "ctrl+o hint", 40, plain);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(visibleWidth(line)).toBe(40);
    expect(lines[0]?.startsWith("╭─ ")).toBe(true);
    expect(lines[0]?.endsWith("╮")).toBe(true);
    expect(lines[1]?.startsWith("│ ")).toBe(true);
    expect(lines[1]?.endsWith(" │")).toBe(true);
    expect(lines[2]?.startsWith("╰─ ")).toBe(true);
    expect(lines[2]?.endsWith("╯")).toBe(true);
  });

  it("renderCard at width 40 never exceeds 40 columns", () => {
    const long = "x".repeat(200);
    const lines = renderCard(
      "bash",
      {
        text: long,
        diff: undefined,
        target: long,
        isError: false,
        expanded: true,
        durationMs: 1234,
      },
      40,
      plain,
    );
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
  });

  it("degrades on very narrow widths: hint dropped, header truncated, no wrap", () => {
    const lines = frameCard(
      "a header far wider than the terminal",
      ["body"],
      "ctrl+o for full output",
      16,
      plain,
    );
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(16);
    expect(lines[lines.length - 1]).not.toContain("ctrl+o");
  });
});

describe("parseDiffLine: generateDiffString shape", () => {
  it("splits sign, line-number field, and code (indent preserved)", () => {
    const p = parseDiffLine("+ 12     const x = 1;");
    expect(p.kind).toBe("add");
    expect(p.num).toBe(" 12");
    expect(p.code).toBe("    const x = 1;");
  });
  it("classifies removals and context", () => {
    expect(parseDiffLine("-  3 old").kind).toBe("del");
    expect(parseDiffLine("   3 same").kind).toBe("ctx");
  });
});

describe("tokenize / langFromPath: dependency-free highlighter", () => {
  it("maps extensions to a spec, unknown → undefined", () => {
    expect(langFromPath("src/a.tsx")).toBeDefined();
    expect(langFromPath("main.py")).toBeDefined();
    expect(langFromPath("notes.txt")).toBeUndefined();
    expect(langFromPath("Makefile")).toBeUndefined();
  });
  it("splits keyword / string / comment / plain spans", () => {
    const spec = langFromPath("a.ts");
    expect(spec).toBeDefined();
    if (spec === undefined) return;
    const spans = tokenize('const x = "hi"; // note', spec);
    const byKind = (k: string): string[] => spans.filter((s) => s.kind === k).map((s) => s.text);
    expect(byKind("keyword")).toContain("const");
    expect(byKind("string")).toContain('"hi"');
    expect(byKind("comment")).toContain("// note");
    // reassembling the spans reproduces the input exactly (full coverage)
    expect(spans.map((s) => s.text).join("")).toBe('const x = "hi"; // note');
  });
  it("respects string escapes and python # comments", () => {
    const py = langFromPath("x.py");
    expect(py).toBeDefined();
    if (py === undefined) return;
    const spans = tokenize('s = "a\\"b" # done', py);
    expect(spans.some((s) => s.kind === "string" && s.text === '"a\\"b"')).toBe(true);
    expect(spans.some((s) => s.kind === "comment" && s.text === "# done")).toBe(true);
  });
});

describe("diffBody: split vs unified themed diff", () => {
  const diff = '+ 1 const a = "x";\n-  2 let b = 1;\n   3 keep';

  it("unified below the threshold: one column, red/green + highlighted tokens", () => {
    const lines = diffBody(diff, "a.ts", SPLIT_MIN_WIDTH - 1, fg);
    expect(lines).toHaveLength(3);
    const body = lines.join("\n");
    expect(body).toContain("«toolDiffAdded:+»"); // add sign green
    expect(body).toContain("«toolDiffRemoved:-»"); // del sign red
    expect(body).toContain("«syntaxKeyword:const»"); // token highlighting on
    expect(body).toContain('«syntaxString:"x"»');
    expect(body).not.toContain(" │ "); // no split separator
  });

  it("side-by-side at/above the threshold: two columns split by a gutter", () => {
    const lines = diffBody(diff, "a.ts", 120, fg);
    const body = lines.join("\n");
    expect(body).toContain("«dim: │ »"); // themed column separator
    // removal sits on the left, addition on the right of the same row
    const paired = lines.find((l) => l.includes("«toolDiffRemoved:-»"));
    expect(paired).toBeDefined();
    expect(paired ?? "").toContain("«toolDiffAdded:+»");
  });

  it("split rows never exceed the inner width (columns fit the card)", () => {
    const width = 120;
    const inner = width - 4;
    const colW = Math.floor((inner - 3) / 2);
    const lines = diffBody(diff, "a.ts", width, plain);
    for (const line of lines) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(inner);
      expect(visibleWidth(line)).toBe(2 * colW + 3);
    }
  });

  it("unknown extension → no highlighting, still red/green", () => {
    const body = diffBody("+ 1 const a = 1;", "notes.txt", 80, fg).join("\n");
    expect(body).toContain("«toolDiffAdded:+»");
    expect(body).not.toContain("«syntaxKeyword:"); // plain text, no tokens
  });
});

describe("duration stamping (shared renderer state)", () => {
  it("stamps once, then freezes the duration at first settled read", () => {
    const state: Record<string, unknown> = {};
    stampStart(state, 1_000);
    stampStart(state, 2_000); // a later re-render must not move the start
    expect(readDurationMs(state, 1_350)).toBe(350);
    expect(readDurationMs(state, 9_999)).toBe(350); // frozen after first read
  });

  it("returns undefined when the seam never stamped", () => {
    expect(readDurationMs({}, 500)).toBeUndefined();
    expect(readDurationMs(undefined, 500)).toBeUndefined();
  });

  it("formats sub-minute and minute durations", () => {
    expect(formatDuration(300)).toBe("0.3s");
    expect(formatDuration(12_400)).toBe("12.4s");
    expect(formatDuration(64_000)).toBe("1m04s");
  });
});

type RenderCtxLike = {
  args: unknown;
  isError: boolean;
  isPartial: boolean;
  executionStarted: boolean;
  state: unknown;
};
const ctxLike = (over: Partial<RenderCtxLike>): RenderCtxLike => ({
  args: {},
  isError: false,
  isPartial: false,
  executionStarted: false,
  state: {},
  ...over,
});

type RenderSurface = {
  renderCall: (a: unknown, t: { fg: Fg }, c: RenderCtxLike) => { render: (w: number) => string[] };
  renderResult: (
    r: { content: { type: string; text: string }[] },
    o: { expanded: boolean; isPartial: boolean },
    t: { fg: Fg },
    c: RenderCtxLike,
  ) => { render: (w: number) => string[] };
};

describe("in-flight rendering", () => {
  it("renderCallLine is a single dim line naming the tool and target", () => {
    const line = renderCallLine("bash", "npm test", fg);
    expect(line).not.toContain("\n");
    expect(line).not.toContain("╭"); // no borders while streaming
    expect(untag(line)).toContain("bash");
    expect(untag(line)).toContain("npm test");
  });

  it("renderCall shows one line while partial and nothing once settled", async () => {
    const h = createHarness();
    await h.load(extension);
    const rc = (h.tools.get("bash") as unknown as RenderSurface).renderCall;
    const running = rc({ command: "npm test" }, { fg }, ctxLike({ isPartial: true }));
    expect(running.render(400)).toHaveLength(1);
    expect(untag(running.render(400)[0] ?? "")).toContain("npm test");
    const settled = rc({ command: "npm test" }, { fg }, ctxLike({ isPartial: false }));
    expect(settled.render(400)).toHaveLength(0);
  });

  it("a partial/streaming result renders nothing (the in-flight line owns the row)", async () => {
    const h = createHarness();
    await h.load(extension);
    const rr = (h.tools.get("bash") as unknown as RenderSurface).renderResult;
    const comp = rr(
      { content: [{ type: "text", text: "partial output" }] },
      { expanded: false, isPartial: true },
      { fg },
      ctxLike({ isPartial: true }),
    );
    expect(comp.render(400)).toHaveLength(0);
  });

  it("a start stamped at renderCall flows into the settled card's duration", async () => {
    const h = createHarness();
    await h.load(extension);
    const surface = h.tools.get("bash") as unknown as RenderSurface;
    const state: Record<string, unknown> = {};
    surface.renderCall(
      { command: "npm test" },
      { fg },
      ctxLike({ isPartial: true, executionStarted: true, state }),
    );
    const comp = surface.renderResult(
      { content: [{ type: "text", text: "done" }] },
      { expanded: false, isPartial: false },
      { fg },
      ctxLike({ state }),
    );
    expect(untag(comp.render(200)[0] ?? "")).toMatch(/· (\d+\.\ds|\d+m\d{2}s)/);
  });
});

describe("summarize", () => {
  it("read → N lines", () =>
    expect(untag(summarize("read", "a\nb", undefined, false, fg))).toBe("2 lines"));
  it("edit → +adds −dels", () => {
    const s = summarize("edit", "", "+x\n+y\n-z", false, fg);
    expect(s).toContain("«success:+2»");
    expect(s).toMatch(/«error:.1»/); // −1, minus-char agnostic
  });
  it("grep → matches · files", () =>
    expect(untag(summarize("grep", "a.ts:1:x\na.ts:2:y\nb.ts:1:z", undefined, false, fg))).toBe(
      "3 matches · 2 files",
    ));
  it("grep → zero on no matches", () =>
    expect(untag(summarize("grep", "No matches found", undefined, false, fg))).toBe(
      "0 matches · 0 files",
    ));
  it("grep → counts recovered from the condenser summary line (content contract)", () => {
    // The shape coding-agent final grep condenser emits.
    const condensed = [
      "34 matches across 3 files:",
      "src/a.ts — 20 matches",
      "src/b.ts — 13 matches",
      "lib/c.ts — 1 match",
      "[sypi: 34 grep matches summarized to per-file counts - kept 4 of 34 lines, " +
        "118 B of 1.1 kB - re-run with a narrower range or filter to see the rest]",
    ].join("\n");
    expect(untag(summarize("grep", condensed, undefined, false, fg))).toBe("34 matches · 3 files");
  });
  it("grep → single-file condensed summary parses too", () =>
    expect(
      untag(
        summarize("grep", "5 matches across 1 file:\nsrc/a.ts — 5 matches", undefined, false, fg),
      ),
    ).toBe("5 matches · 1 file"));
  it("ls → entries", () =>
    expect(untag(summarize("ls", "a\nb\nc", undefined, false, fg))).toBe("3 entries"));
  it("write → bytes", () =>
    expect(untag(summarize("write", "wrote 128 bytes", undefined, false, fg))).toBe("128 b"));
  it("bash error → exit code", () =>
    expect(untag(summarize("bash", "exit code: 2", undefined, true, fg))).toBe("exit 2"));
});

describe("describeTarget", () => {
  it("bash → collapsed command", () =>
    expect(describeTarget("bash", { command: "npm   run\n check" })).toBe("npm run check"));
  it("grep → pattern · path", () =>
    expect(describeTarget("grep", { pattern: "foo", path: "src" })).toBe("foo · src"));
  it("read → path", () => expect(describeTarget("read", { path: "core/x.ts" })).toBe("core/x.ts"));
  it("missing args → empty string", () => expect(describeTarget("read", undefined)).toBe(""));
});

describe("resultText", () => {
  it("returns the first text block", () => {
    const result = { content: [{ type: "text", text: "hi" }] } as unknown as Parameters<
      typeof resultText
    >[0];
    expect(resultText(result)).toBe("hi");
  });
});

describe("SKIP list", () => {
  it("skips built-ins another extension owns (hashline → edit), not the rest", () => {
    expect(SKIP.has("edit")).toBe(true);
    expect(SKIP.has("read")).toBe(false);
  });
});

describe("extension registration (mock-loop)", () => {
  it("overrides the six free built-ins and skips edit (hashline owns it)", async () => {
    const h = createHarness();
    await h.load(extension);
    for (const name of ["read", "grep", "find", "ls", "write", "bash"]) {
      expect(h.tools.has(name)).toBe(true);
    }
    expect(h.tools.has("edit")).toBe(false);
  });

  it("declares its own activity phrasing for the live indicator", async () => {
    const h = createHarness();
    await h.load(extension);
    expect(activityPhrase(declaredActivities, "read", { path: "/repo/manager.ts" })).toEqual({
      verb: "reading",
      subject: "manager.ts",
    });
    expect(activityPhrase(declaredActivities, "bash", { command: "npm run check" })).toEqual({
      verb: "running",
      subject: "npm",
    });
    // every phrase is lowercase and present-tense, per the interface wording rule
    for (const name of ["read", "grep", "find", "ls", "write", "bash"]) {
      const verb = declaredActivities.get(name)?.verb ?? "";
      expect(verb, name).toMatch(/^[a-z]+ing$/u);
    }
    declaredActivities.clear();
  });

  it("wires a bordered, width-clamped card through renderResult", async () => {
    const h = createHarness();
    await h.load(extension);
    const read = h.tools.get("read");
    expect(read).toBeDefined();
    // renderResult is present at runtime but omitted from the harness RegisteredTool type.
    const rr = (read as unknown as RenderSurface).renderResult;
    const comp = rr(
      { content: [{ type: "text", text: "l1\nl2\nl3" }] },
      { expanded: false, isPartial: false },
      { fg },
      ctxLike({ args: { path: "core/x.ts" } }),
    );
    expect(untag(comp.render(400)[0] ?? "")).toContain("core/x.ts");
    expect(untag(comp.render(400)[0] ?? "")).toContain("3 lines");
    expect(comp.render(400)[0]).toContain("╭");
    // The clamp holds even when the marker fg inflates measured width.
    for (const line of comp.render(30)) expect(visibleWidth(line)).toBeLessThanOrEqual(30);
  });
});
