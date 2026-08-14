import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CONFIG = readFileSync(new URL("../site/zensical.toml", import.meta.url), "utf8");
const STYLESHEET = readFileSync(
  new URL("../site/docs/stylesheets/sypi.css", import.meta.url),
  "utf8",
);
const MARK = new URL("../site/docs/assets/sypi-mark.svg", import.meta.url);

describe("documentation brand", () => {
  it("loads the shipped SyPi stylesheet through Zensical", () => {
    expect(CONFIG).toContain('extra_css = ["stylesheets/sypi.css"]');
  });

  it("uses the shipped SyPi mark for the site logo and favicon", () => {
    expect(CONFIG).toContain('logo = "assets/sypi-mark.svg"');
    expect(CONFIG).toContain('favicon = "assets/sypi-mark.svg"');
    expect(existsSync(MARK)).toBe(true);

    const mark = readFileSync(MARK, "utf8");
    expect(mark).toContain('viewBox="0 0 200 200"');
    expect(mark.match(/<polygon /gu)).toHaveLength(6);
    for (const color of ["#4A4499", "#E8623D", "#1B1840", "#F7F5F0"]) expect(mark).toContain(color);
  });

  it("defines a coherent dark Material palette from the brand tokens", () => {
    expect(CONFIG).toContain('scheme = "slate"');
    expect(STYLESHEET).toContain("--md-primary-fg-color:");
    expect(STYLESHEET).toContain("--md-default-bg-color:");
    expect(STYLESHEET).toContain("--md-default-fg-color:");
    expect(STYLESHEET).toContain("#0f0820");
    expect(STYLESHEET).toContain("#a78bfa");
    expect(STYLESHEET).toContain("#ff7a8a");
    expect(STYLESHEET).toContain("#f8f5ff");
  });
});
