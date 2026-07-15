/**
 * Glyph policy, enforced (T-099).
 *
 * The rule: icons rendered in the terminal are **Nerd Font glyphs only** — no
 * emoji, no dingbats, no geometric shapes. The user runs an NF-patched
 * terminal, NF is consistent across terminals, and the mixed set this repo had
 * accumulated (U+2713, U+2717, U+25C8, U+25C7, U+25C6, U+25CE, U+25B8, U+26A0,
 * U+276F) rendered inconsistently. Named by codepoint, not shown: this file is
 * scanned by the very rule it documents.
 *
 * There is no lint plugin for this: oxlint 1.73 registers 615 rules and not one
 * matches emoji/unicode/irregular, and adding ESLint alongside oxlint to police
 * a single rule would contradict CLAUDE.md §3. So it is a test — it runs inside
 * `npm run check` for free.
 *
 * What is NOT banned, deliberately:
 *  - Typographic punctuation (— … · × ≤). 1,180 em-dashes live in prose; NF has
 *    no replacement for punctuation and rewriting them would mangle readable
 *    comments.
 *  - Arrows (→ ↑ ↓). 334 of them, almost all prose ("1200 → 1.2k").
 *  - Box drawing (─ │ ┊ ╭). Box drawing IS the standard for TUI frames; NF has
 *    no substitute, and the statusline/tools cards are built from it.
 *
 * Markdown is checked for emoji only. Docs are read on GitHub in a browser,
 * where Nerd Font private-use codepoints render as tofu — so .md uses ASCII
 * (`[x]`, `-`) rather than glyphs.
 */
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// U+FE0F (the emoji-presentation selector) is a combining mark, so it is
// alternated rather than put in the character class — inside one it trips
// no-misleading-character-class, and rightly so.
/** Emoji, Misc Symbols, Dingbats, Geometric Shapes, and emoji-presentation. */
const BANNED_IN_SOURCE =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{25A0}-\u{25FF}]|\u{FE0F}/u;

/** Markdown renders in browsers, so only pictographs are banned there. */
const BANNED_IN_DOCS = /[\u{1F000}-\u{1FAFF}]|\u{FE0F}/u;

/** Nerd Font private use: BMP (E000-F8FF) plus the supplementary planes. */
const NERD_FONT = /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;

function tracked(extension: string): string[] {
  return execSync("git ls-files", { encoding: "utf8", cwd: process.cwd() })
    .trim()
    .split("\n")
    .filter((f) => f.endsWith(extension));
}

function offenders(files: string[], banned: RegExp): string[] {
  const out: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    text.split("\n").forEach((line, i) => {
      const hits = [...new Set([...line].filter((c) => banned.test(c)))];
      if (hits.length === 0) return;
      const named = hits.map((c) => `${c} (U+${c.codePointAt(0)?.toString(16).toUpperCase()})`);
      out.push(`${file}:${i + 1} — ${named.join(", ")}`);
    });
  }
  return out;
}

describe("glyph policy", () => {
  it("no emoji, dingbats, or geometric shapes in TypeScript — Nerd Font only", () => {
    const bad = offenders(tracked(".ts"), BANNED_IN_SOURCE);
    expect(
      bad,
      `Use a Nerd Font glyph instead (see extensions/jardopi-statusline ICONS).\n` +
        `Verified picks: check U+F00C, times U+F00D, circle U+F111, circle_o U+F10C,\n` +
        `caret_right U+F0DA, bullseye U+F140, warning U+F071, chevron_right U+F054,\n` +
        `arrow_left U+F060, trash U+F1F8, users U+F0C0.\n\n` +
        bad.join("\n"),
    ).toEqual([]);
  });

  it("no emoji in markdown (docs render on GitHub, where NF glyphs are tofu)", () => {
    const bad = offenders(tracked(".md"), BANNED_IN_DOCS);
    expect(
      bad,
      `Use ASCII in docs — NF private-use codepoints do not render in a browser.\n\n${bad.join("\n")}`,
    ).toEqual([]);
  });

  it("does not ban the punctuation, arrows, and box-drawing the repo relies on", () => {
    // Guards the guard: a future tightening that swept these up would demand
    // rewriting ~1,500 lines of prose and every TUI frame.
    for (const ch of ["—", "…", "·", "→", "↑", "─", "│", "┊", "×", "≤"]) {
      expect(BANNED_IN_SOURCE.test(ch), `${ch} must stay legal`).toBe(false);
    }
  });

  it("recognises the Nerd Font range the statusline actually uses", () => {
    for (const ch of ["", "", "", ""]) {
      expect(NERD_FONT.test(ch)).toBe(true);
      expect(BANNED_IN_SOURCE.test(ch), "NF glyphs must not trip the ban").toBe(false);
    }
  });
});
