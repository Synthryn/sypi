/**
 * Glyph policy, enforced: terminal icons are Nerd Font glyphs only — no
 * emoji, dingbats, or geometric shapes. The mixed set this repo had (U+2713,
 * U+2717, U+25C8, U+25C7, U+25C6, U+25CE, U+25B8, U+26A0, U+276F) rendered
 * inconsistently across terminals. Named by codepoint, not shown: this file
 * is scanned by its own rule.
 *
 * No lint plugin covers this (oxlint's rules have nothing for emoji/unicode),
 * so it runs as a vitest test instead, free inside `npm run check`.
 *
 * Deliberately NOT banned:
 *  - Typographic punctuation (— … · × ≤): 1,180 em-dashes live in prose; NF
 *    has no replacement for punctuation.
 *  - Arrows (→ ↑ ↓): 334 of them, almost all prose ("1200 → 1.2k").
 *  - Box drawing (─ │ ┊ ╭): the standard for TUI frames; NF has no substitute.
 *
 * Markdown bans only emoji — it renders on GitHub, where NF private-use
 * codepoints show as tofu, so docs use ASCII (`[x]`, `-`) instead.
 */
import { existsSync, readFileSync } from "node:fs";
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

/**
 * Inherited source is outside our style rules until it is deliberately adopted,
 * the same boundary the linter and formatter already draw.
 */
const INHERITED = "packages/";
const DOCUMENTATION_EXAMPLES = "site/docs/extend/extension-examples/";

/**
 * The tokenizer's calibration corpus. The estimator charges non-Latin
 * non-ASCII per UTF-8 byte, and the only way to measure whether that rule holds
 * is to tokenize text that actually contains emoji, arrows and accented Latin.
 * The policy this file enforces is about glyphs a terminal renders; these are
 * measurement inputs that no surface draws.
 */
const MEASUREMENT_CORPUS = "packages/extensions/core/sypi-budget/fixtures.ts";

function tracked(extension: string): string[] {
  return execSync("git ls-files", { encoding: "utf8", cwd: process.cwd() })
    .trim()
    .split("\n")
    .filter(
      (file) =>
        file.endsWith(extension) &&
        !file.startsWith(INHERITED) &&
        !file.startsWith(DOCUMENTATION_EXAMPLES) &&
        file !== MEASUREMENT_CORPUS &&
        existsSync(file),
    );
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
      const hits = [...new Set(Array.from(line).filter((c) => banned.test(c)))];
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
      `Use a Nerd Font glyph instead (see the package HUD ICONS).\n` +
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

  /**
   * One NUL anywhere in a file makes git report `Bin <n> -> <n>` instead of a
   * diff, and makes grep return nothing for strings that are present — a search
   * finding nothing reads as code that is not there. Read as bytes: a NUL
   * survives a UTF-8 read intact but is invisible to every other check here.
   */
  it("no NUL byte in TypeScript — one makes the whole file binary to git and grep", () => {
    const bad = tracked(".ts").filter((file) => readFileSync(file).includes(0));
    expect(
      bad,
      `Write the escape ("\\u0000") rather than the byte, and prefer a sentinel ` +
        `that validation already rejects.\n\n${bad.join("\n")}`,
    ).toEqual([]);
  });
});
