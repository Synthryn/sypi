import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CONFIG = readFileSync(new URL("../site/zensical.toml", import.meta.url), "utf8");
const STYLESHEET = readFileSync(
  new URL("../site/docs/stylesheets/sypi.css", import.meta.url),
  "utf8",
);

function paletteBlock(scheme: string): string | undefined {
  const start = STYLESHEET.indexOf(`[data-md-color-scheme="${scheme}"] {`);
  if (start === -1) return undefined;
  const end = STYLESHEET.indexOf("\n}", start);
  return end === -1 ? undefined : STYLESHEET.slice(start, end);
}

describe("documentation brand", () => {
  it("loads the shipped Synthryn stylesheet through Zensical", () => {
    expect(CONFIG).toContain('extra_css = ["stylesheets/sypi.css"]');
  });

  it("defines coherent light and dark Material palettes from the brand tokens", () => {
    for (const scheme of ["default", "slate"]) {
      const block = paletteBlock(scheme);
      expect(block, `${scheme} palette`).toContain("--md-primary-fg-color:");
      expect(block, `${scheme} palette`).toContain("--md-default-bg-color:");
      expect(block, `${scheme} palette`).toContain("--md-default-fg-color:");
    }
    expect(STYLESHEET).toContain("#1b1840");
    expect(STYLESHEET).toContain("#4a4499");
    expect(STYLESHEET).toContain("#e8623d");
    expect(STYLESHEET).toContain("#f7f5f0");
  });
});
