import { describe, expect, it } from "vitest";
import { formatDuration } from "@synthryn/sypi-coding-agent";
import { ActivityRegistry, ActivityTracker } from "../../../../core/tui/activity.ts";
import type { Fg } from "../../../../core/card.ts";
import { visibleWidth } from "../../../../core/width.ts";
import {
  type CardInput,
  genericToolCard,
  readDurationMs,
  renderCallLine,
  renderToolCard,
  resultText,
  stampStart,
  strArg,
  toolCardRenderers,
} from "../../../../core/toolcard.ts";

/** Marker style: «token:text» so assertions see exactly what was painted. */
const fg: Fg = (color, text) => `«${color}:${text}»`;
const untag = (s: string): string => s.replace(/«[^:]*:/g, "").replace(/»/g, "");
/** Identity colouring: exact-width assertions need unpainted lines. */
const plain: Fg = (_color, text) => text;

function genericCard(name: string, over: Partial<CardInput>, width = 80): string[] {
  const base: CardInput = {
    text: "",
    diff: undefined,
    target: "",
    isError: false,
    expanded: false,
    durationMs: undefined,
  };
  return renderToolCard(name, genericToolCard(), { ...base, ...over }, width, fg);
}

describe("genericToolCard: default spec", () => {
  it("collapsed success is a one-line header + footer, no glyph", () => {
    const lines = genericCard("memory", { text: "a\nb\nc" });
    expect(lines).toHaveLength(2);
    const header = untag(lines[0] ?? "");
    expect(header).toContain("memory");
    expect(header).toContain("3 lines"); // line-count summary
    expect(header).toContain("→");
  });

  it("singular line count reads '1 line'", () => {
    expect(untag(genericCard("x", { text: "only one" })[0] ?? "")).toContain("1 line");
  });

  it("empty output summarises as 'done' and drops the ctrl+o hint", () => {
    const lines = genericCard("scratch", { text: "" });
    expect(lines).toHaveLength(2);
    expect(untag(lines[0] ?? "")).toContain("done");
    expect(untag(lines[1] ?? "")).not.toContain("ctrl+o");
  });

  it("an error keeps its first line inside the borders, in red", () => {
    const lines = genericCard("debug", { text: "boom happened\ntrace...", isError: true });
    expect(lines).toHaveLength(3);
    expect(untag(lines[1] ?? "")).toContain("boom happened");
    expect(lines[1]).toContain("«error:boom happened»");
  });

  it("expands the full payload between the borders on ctrl+o", () => {
    const big = Array.from({ length: 12 }, (_, i) => `row ${i}`).join("\n");
    const collapsed = genericCard("web", { text: big });
    expect(collapsed).toHaveLength(2); // header + hinted footer
    expect(untag(collapsed[1] ?? "")).toContain("ctrl+o");
    const expanded = genericCard("web", { text: big, expanded: true });
    expect(expanded).toHaveLength(2 + 12);
    expect(untag(expanded[12] ?? "")).toContain("row 11");
  });

  it("shows the duration in the header when one was stamped", () => {
    const header = genericCard("web", { text: "ok", durationMs: 300 }, 200)[0] ?? "";
    expect(untag(header)).toContain("· 0.3s");
  });

  it("a custom target renders after the name", () => {
    const spec = genericToolCard({ target: (a) => strArg(a, "url") ?? "" });
    const input: CardInput = {
      text: "ok",
      diff: undefined,
      target: "example.com",
      isError: false,
      expanded: false,
      durationMs: undefined,
    };
    expect(untag(renderToolCard("web", spec, input, 80, fg)[0] ?? "")).toContain("example.com");
    // the spec's target function reads the arg it was given
    expect(spec.target({ url: "example.com" })).toBe("example.com");
  });
});

describe("width discipline (borders never wrap)", () => {
  it("renderToolCard at width 40 never exceeds 40 columns", () => {
    const long = "x".repeat(200);
    const lines = renderToolCard(
      "web",
      genericToolCard(),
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
});

type Ctx = {
  args: unknown;
  isError: boolean;
  isPartial: boolean;
  executionStarted: boolean;
  state: unknown;
};
const ctx = (over: Partial<Ctx>): Ctx => ({
  args: {},
  isError: false,
  isPartial: false,
  executionStarted: false,
  state: {},
  ...over,
});

describe("toolCardRenderers: registration surface", () => {
  const theme = { fg } as unknown as Parameters<
    ReturnType<typeof toolCardRenderers>["renderCall"]
  >[1];

  it("in-flight shows one dim line, settled call shows nothing", () => {
    const r = toolCardRenderers("web", genericToolCard());
    const running = r.renderCall({ op: "fetch" }, theme, ctx({ isPartial: true }));
    expect(running.render(200)).toHaveLength(1);
    const settled = r.renderCall({ op: "fetch" }, theme, ctx({ isPartial: false }));
    expect(settled.render(200)).toHaveLength(0);
  });

  it("a partial result renders nothing (the in-flight line owns the row)", () => {
    const r = toolCardRenderers("web", genericToolCard());
    const comp = r.renderResult(
      { content: [{ type: "text", text: "partial" }] } as never,
      { expanded: false, isPartial: true } as never,
      theme,
      ctx({ isPartial: true }),
    );
    expect(comp.render(200)).toHaveLength(0);
  });

  it("a settled result renders the bordered card with the summary", () => {
    const r = toolCardRenderers("web", genericToolCard());
    const comp = r.renderResult(
      { content: [{ type: "text", text: "l1\nl2" }] } as never,
      { expanded: false, isPartial: false } as never,
      theme,
      ctx({}),
    );
    const header = untag(comp.render(200)[0] ?? "");
    expect(header).toContain("web");
    expect(header).toContain("2 lines");
    expect(comp.render(200)[0]).toContain("╭");
  });
});

function wired(): { registry: ActivityRegistry; tracker: ActivityTracker } {
  const registry = new ActivityRegistry();
  return { registry, tracker: new ActivityTracker(registry, () => 0) };
}

describe("toolCardRenderers: the live activity feed", () => {
  const theme = { fg } as unknown as Parameters<
    ReturnType<typeof toolCardRenderers>["renderCall"]
  >[1];

  it("declares the tool's own phrasing at registration", () => {
    const { registry, tracker } = wired();
    const spec = genericToolCard({
      activity: { verb: "fetching", subject: (a) => strArg(a, "url") ?? "" },
    });
    toolCardRenderers("web", spec, { registry, tracker });
    expect(registry.get("web")?.verb).toBe("fetching");
  });

  it("declares nothing for a tool that stated nothing", () => {
    const { registry, tracker } = wired();
    toolCardRenderers("web", genericToolCard(), { registry, tracker });
    expect(registry.size).toBe(0);
  });

  it("begins on the first streamed fragment and refines as arguments arrive", () => {
    const { registry, tracker } = wired();
    const spec = genericToolCard({
      activity: { verb: "fetching", subject: (a) => strArg(a, "url") ?? "" },
    });
    const r = toolCardRenderers("web", spec, { registry, tracker });
    const state: Record<string, unknown> = {};
    r.renderCall({}, theme, ctx({ isPartial: true, state }));
    expect(tracker.current()).toMatchObject({ verb: "fetching", subject: "" });
    r.renderCall({ url: "https://example.com/page" }, theme, ctx({ isPartial: true, state }));
    expect(tracker.current()?.subject).toBe("page");
  });

  it("drops the call from the live set once its card settles", () => {
    const { registry, tracker } = wired();
    const spec = genericToolCard({ activity: { verb: "fetching" } });
    const r = toolCardRenderers("web", spec, { registry, tracker });
    const state: Record<string, unknown> = {};
    r.renderCall({}, theme, ctx({ isPartial: true, state }));
    expect(tracker.size).toBe(1);
    r.renderResult(
      { content: [{ type: "text", text: "ok" }] } as never,
      { expanded: false, isPartial: false } as never,
      theme,
      ctx({ state }),
    );
    expect(tracker.size).toBe(0);
  });
});

describe("duration + result helpers", () => {
  it("stamps once, then freezes the duration at first settled read", () => {
    const state: Record<string, unknown> = {};
    stampStart(state, 1_000);
    stampStart(state, 2_000);
    expect(readDurationMs(state, 1_350)).toBe(350);
    expect(readDurationMs(state, 9_999)).toBe(350);
  });

  it("formats sub-minute and minute durations", () => {
    expect(formatDuration(300)).toBe("0.3s");
    expect(formatDuration(64_000)).toBe("1m04s");
  });

  it("resultText returns the first text block; strArg reads string fields", () => {
    expect(resultText({ content: [{ type: "text", text: "hi" }] } as never)).toBe("hi");
    expect(strArg({ url: "u" }, "url")).toBe("u");
    expect(strArg({ n: 1 }, "n")).toBeUndefined();
    expect(strArg(null, "x")).toBeUndefined();
  });

  it("renderCallLine names the tool and its target on one borderless line", () => {
    const line = renderCallLine("web", genericToolCard(), "fetch example.com", fg);
    expect(line).not.toContain("╭");
    expect(untag(line)).toContain("web");
    expect(untag(line)).toContain("fetch example.com");
  });
});
