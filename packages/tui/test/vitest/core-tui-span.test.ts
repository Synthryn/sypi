import { describe, expect, it } from "vitest";
import type { Theme } from "@synthryn/sypi-coding-agent";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import {
  bindTheme as boundTheme,
  legacyBackgroundSpan as bgSpan,
  legacySpan as span,
  legacyStyledWidth as styledWidth,
  renderLegacyStyledText as renderSpans,
  type Background as Bg,
} from "../../../coding-agent/src/core/tui/span.ts";
import { table } from "../../../coding-agent/src/core/tui/table.ts";

// A double mimicking theme.fg: SGR colour open, foreground-only reset close —
// this exact reset strips an outer colour when nested calls aren't repainted.
const RESET = "\x1b[39m";
const CODES: Record<string, string> = {
  error: "\x1b[31m",
  syntaxKeyword: "\x1b[35m",
  dim: "\x1b[2m",
};
const fg: Fg = (color, text) => `${CODES[color] ?? "\x1b[0m"}${text}${RESET}`;
// A double mimicking theme.bg: arms a background around already-painted text.
const bg: Bg = (role, text) => `«bg:${role}»${text}«/bg»`;
const RED = CODES["error"] ?? "";
const MAG = CODES["syntaxKeyword"] ?? "";
const DIM = CODES["dim"] ?? "";

describe("core/tui renderSpans", () => {
  it("renders plain text outside any span unpainted", () => {
    expect(renderSpans("abc", fg)).toBe("abc");
  });

  it("paints a flat span with its role", () => {
    expect(renderSpans(span("error", "abc"), fg)).toBe(`${RED}abc${RESET}`);
  });

  it("re-establishes the outer colour after a nested span's reset", () => {
    // " b" must render red even though the keyword span emitted a reset right
    // before it — the outer colour has to be repainted after the nested reset.
    const out = renderSpans(span("error", "a ", span("syntaxKeyword", "kw"), " b"), fg);
    expect(out).toBe(`${RED}a ${RESET}${MAG}kw${RESET}${RED} b${RESET}`);
  });

  it("unwinds a two-level nest back through each ancestor role", () => {
    const out = renderSpans(span("error", span("dim", span("syntaxKeyword", "x"), "y"), "z"), fg);
    expect(out).toBe(`${MAG}x${RESET}${DIM}y${RESET}${RED}z${RESET}`);
  });

  it("concatenates runs — every colour open is closed before the next opens", () => {
    const out = renderSpans(span("error", "a", span("dim", "b"), "c"), fg);
    const opens = out.split(RESET).length - 1;
    expect(opens).toBe(3);
    expect(out.includes(`${RED}${DIM}`)).toBe(false);
  });

  it("coalesces adjacent leaves with the same role into one paint", () => {
    expect(renderSpans(span("error", "a", "b"), fg)).toBe(`${RED}ab${RESET}`);
  });

  it("skips empty leaves entirely — no orphan escape pairs", () => {
    expect(renderSpans(span("error", "", span("dim", "")), fg)).toBe("");
  });

  it("concatenates array children in order, mixing plain and styled", () => {
    const out = renderSpans(["a", span("dim", "b"), "c"], fg);
    expect(out).toBe(`a${DIM}b${RESET}c`);
  });
});

describe("core/tui renderSpans background roles", () => {
  it("arms a chip background around the foreground paint of its run", () => {
    const out = renderSpans(bgSpan("customMessageBg", span("error", "x")), fg, bg);
    expect(out).toBe(`«bg:customMessageBg»${RED}x${RESET}«/bg»`);
  });

  it("ignores the background role when no bg painter is supplied", () => {
    expect(renderSpans(bgSpan("customMessageBg", span("error", "x")), fg)).toBe(`${RED}x${RESET}`);
  });

  it("lets a nested span keep the inherited background", () => {
    const out = renderSpans(bgSpan("customMessageBg", "a", span("dim", "b")), fg, bg);
    expect(out).toBe(`«bg:customMessageBg»a«/bg»«bg:customMessageBg»${DIM}b${RESET}«/bg»`);
  });

  it("adds nothing to the measured width", () => {
    expect(styledWidth(bgSpan("customMessageBg", span("error", "ab")))).toBe(2);
  });
});

describe("core/tui styledWidth", () => {
  it("sums leaf widths across nesting, roles adding nothing", () => {
    expect(styledWidth(span("error", "ab", span("dim", "cd")))).toBe(4);
  });

  it("counts a wide glyph as two columns", () => {
    // CJK rather than emoji: same width-2 property, and the repo bans emoji.
    expect(styledWidth(span("error", "漢", span("dim", "ab")))).toBe(4);
  });

  it("measures plain strings and empty trees", () => {
    expect(styledWidth("abc")).toBe(3);
    expect(styledWidth([])).toBe(0);
  });
});

describe("core/tui boundTheme — the standalone-call contract", () => {
  // A Theme double whose paint methods read `this` — Pi's real Theme reads
  // `this.fgColors`. Detach the method from its object and `this` is undefined
  // (ESM is strict mode), so a BARE call throws the exact app-fatal TypeError
  // boundTheme exists to prevent. Methods, never arrows, so `this` binds late.
  class ThemeDouble {
    private readonly fgCodes: Record<string, string> = { error: RED };
    fg(color: string, text: string): string {
      return `${this.fgCodes[color] ?? ""}${text}${RESET}`;
    }
    bg(role: string, text: string): string {
      return `«${role}»${text}«/»`;
    }
    bold(text: string): string {
      return `**${text}**`;
    }
  }
  // boundTheme wants a full Theme; the double supplies only the three paint/weight
  // methods a core component ever calls — cast past the unused surface (test double).
  const makeTheme = (): Theme => new ThemeDouble() as unknown as Theme;

  it("throws when a raw theme method is passed BARE into renderSpans", () => {
    const theme = makeTheme();
    // renderSpans calls `fg(role, text)` with no receiver — `this` is lost.
    expect(() => renderSpans(span("error", "x"), theme.fg)).toThrow(TypeError);
  });

  it("renders — never throws — when fg is extracted via boundTheme", () => {
    const theme = makeTheme();
    expect(() => renderSpans(span("error", "x"), boundTheme(theme).fg)).not.toThrow();
    expect(renderSpans(span("error", "x"), boundTheme(theme).fg)).toBe(`${RED}x${RESET}`);
  });

  it("locks the contract at the component level: table throws raw, renders bound", () => {
    const theme = makeTheme();
    const spec = { columns: [{ header: "k" }], rows: [[span("error", "v")]] } as const;
    expect(() => table(spec, theme.fg)(20)).toThrow(TypeError);
    expect(() => table(spec, boundTheme(theme).fg)(20)).not.toThrow();
    expect(table(spec, boundTheme(theme).fg)(20)).toContain(`${RED}v${RESET}`);
  });

  it("exposes bg and bold as standalone callables too", () => {
    const bound = boundTheme(makeTheme());
    expect(bound.bg("selectedBg", "x")).toBe("«selectedBg»x«/»");
    expect(bound.bold("x")).toBe("**x**");
  });
});
