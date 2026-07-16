import { describe, expect, it } from "vitest";
import { visibleWidth } from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import extension, {
  describeTarget,
  renderCallLine,
  renderCard,
  resultText,
  SKIP,
  summarize,
  type CardInput,
  type Fg,
} from "./index.ts";

/** Marker style: «token:text» so assertions can see exactly what was painted. */
const fg: Fg = (color, text) => `«${color}:${text}»`;
/** Strip the markers to read the plain painted content back. */
const untag = (s: string): string => s.replace(/«[^:]*:/g, "").replace(/»/g, "");

function card(name: string, over: Partial<CardInput>): string[] {
  const base: CardInput = {
    text: "",
    diff: undefined,
    target: "",
    isError: false,
    expanded: false,
  };
  return renderCard(name, { ...base, ...over }, fg);
}

describe("renderCard — hybrid layout", () => {
  it("renders one line on success: mark, family colour, target, summary", () => {
    const lines = card("read", { text: "a\nb\nc", target: "core/x.ts" });
    expect(lines).toHaveLength(1);
    const line = lines[0] ?? "";
    expect(line).toContain("«success:»");
    expect(line).toContain("«mdQuote:"); // read family = maple cyan token
    expect(untag(line)).toContain("core/x.ts");
    expect(untag(line)).toContain("3 lines");
  });

  it("adds a dim-red detail line only on failure (hybrid)", () => {
    const lines = card("bash", {
      text: "boom happened\nexit code: 1",
      target: "npm test",
      isError: true,
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("«error:»");
    expect(untag(lines[0] ?? "")).toContain("exit 1");
    expect(untag(lines[1] ?? "")).toContain("boom happened");
  });

  it("expands an edit diff into coloured +/- lines", () => {
    const lines = card("edit", {
      diff: "+ added\n- removed\n context",
      target: "a.ts",
      expanded: true,
    });
    expect(untag(lines[0] ?? "")).toContain("+1");
    const body = lines.join("\n");
    expect(body).toContain("«toolDiffAdded:+ added»");
    expect(body).toContain("«toolDiffRemoved:- removed»");
    expect(body).toContain("«toolDiffContext: context»");
  });

  it("expands bash into the command then its output", () => {
    const body = card("bash", { text: "hello\nworld", target: "echo hi", expanded: true }).join(
      "\n",
    );
    expect(body).toContain("«dim:$ echo hi»");
    expect(body).toContain("«toolOutput:hello»");
  });

  it("collapses a 100-line success payload to exactly one line (T-132 budget)", () => {
    const big = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    expect(card("bash", { text: big, target: "npm test" })).toHaveLength(1);
    expect(card("read", { text: big, target: "x.ts" })).toHaveLength(1);
  });

  it("expanded appends every payload line after the header", () => {
    const big = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const lines = card("read", { text: big, target: "x.ts", expanded: true });
    expect(lines).toHaveLength(1 + 20);
    expect(untag(lines[20] ?? "")).toContain("line 19");
  });
});

type RenderCtxLike = { args: unknown; isError: boolean; isPartial: boolean };
const ctxLike = (over: Partial<RenderCtxLike>): RenderCtxLike => ({
  args: {},
  isError: false,
  isPartial: false,
  ...over,
});

describe("in-flight rendering (T-132)", () => {
  type RenderSurface = {
    renderCall: (
      a: unknown,
      t: { fg: Fg },
      c: RenderCtxLike,
    ) => { render: (w: number) => string[] };
    renderResult: (
      r: { content: { type: string; text: string }[] },
      o: { expanded: boolean; isPartial: boolean },
      t: { fg: Fg },
      c: RenderCtxLike,
    ) => { render: (w: number) => string[] };
  };

  it("renderCallLine is a single dim line naming the tool and target", () => {
    const line = renderCallLine("bash", "npm test", fg);
    expect(line).not.toContain("\n");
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

  it("wires a compact, width-clamped card through renderResult", async () => {
    const h = createHarness();
    await h.load(extension);
    const read = h.tools.get("read");
    expect(read).toBeDefined();
    // renderResult is present at runtime but omitted from the harness RegisteredTool type.
    type Renderable = {
      renderResult: (
        r: { content: { type: string; text: string }[] },
        o: { expanded: boolean; isPartial: boolean },
        t: { fg: Fg },
        c: { args: unknown; isError: boolean },
      ) => { render: (w: number) => string[] };
    };
    const rr = (read as unknown as Renderable).renderResult;
    const comp = rr(
      { content: [{ type: "text", text: "l1\nl2\nl3" }] },
      { expanded: false, isPartial: false },
      { fg },
      { args: { path: "core/x.ts" }, isError: false },
    );
    expect(untag(comp.render(400)[0] ?? "")).toContain("core/x.ts");
    expect(untag(comp.render(400)[0] ?? "")).toContain("3 lines");
    // The clamp holds even when the marker fg inflates measured width.
    for (const line of comp.render(30)) expect(visibleWidth(line)).toBeLessThanOrEqual(30);
  });
});
