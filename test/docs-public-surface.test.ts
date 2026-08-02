import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const README = readFileSync(resolve(ROOT, "README.md"), "utf8");
const SITE = resolve(ROOT, "site/docs");
const CONFIG = readFileSync(resolve(ROOT, "site/zensical.toml"), "utf8");

function localMarkdownLinks(markdown: string): string[] {
  return [...markdown.matchAll(/\[[^\]]+\]\(([^)#]+\.md)(?:#[^)]+)?\)/gu)].map(
    (match) => match[1] ?? "",
  );
}

describe("public documentation surface", () => {
  it("offers the authentication reference from the site navigation", () => {
    expect(CONFIG).toContain('{ "Authentication" = "reference/authentication.md" }');
    expect(existsSync(resolve(SITE, "reference/authentication.md"))).toBe(true);
  });

  it("keeps the README's public entry points local and truthful", () => {
    expect(README).toContain("standalone terminal coding agent");
    expect(README).toMatch(/There is no documented npm, Homebrew, or installer\s+path yet\./u);
    expect(README).not.toMatch(/\bjardopi\b/iu);
    for (const link of localMarkdownLinks(README))
      expect(existsSync(resolve(dirname(resolve(ROOT, "README.md")), link))).toBe(true);
  });
});
