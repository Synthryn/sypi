import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const README = readFileSync(resolve(ROOT, "README.md"), "utf8");
const SITE = resolve(ROOT, "site/docs");
const CONFIG = readFileSync(resolve(ROOT, "site/zensical.toml"), "utf8");

function localMarkdownLinks(markdown: string): string[] {
  return [...markdown.matchAll(/\[[^\]]+\]\(([^)#]+\.md)(?:#[^)]+)?\)/gu)]
    .map((match) => match[1] ?? "")
    .filter((link) => !link.includes("://"));
}

function configuredPages(config: string): string[] {
  return [...config.matchAll(/=\s+"([^"\n]+\.md)"/gu)].map((match) => match[1] ?? "");
}

describe("public documentation surface", () => {
  it("offers the provider sign-in reference from the site navigation", () => {
    expect(CONFIG).toContain('{ "Connect a model provider" = "start/connect-a-model.md" }');
    const page = readFileSync(resolve(SITE, "start/connect-a-model.md"), "utf8");
    expect(page).toContain("/login");
    expect(page).toContain("~/.sypi/credentials.sqlite");
  });

  it("keeps every configured page and local documentation link resolvable", () => {
    for (const page of configuredPages(CONFIG)) {
      expect(existsSync(resolve(SITE, page)), `navigation target ${page}`).toBe(true);
    }
    for (const page of configuredPages(CONFIG)) {
      const path = resolve(SITE, page);
      for (const link of localMarkdownLinks(readFileSync(path, "utf8"))) {
        expect(existsSync(resolve(dirname(path), link)), `${page} link ${link}`).toBe(true);
      }
    }
  });

  it("keeps runnable examples with their documentation and test fixtures isolated", () => {
    expect(existsSync(resolve(ROOT, "packages/coding-agent/examples"))).toBe(false);
    expect(existsSync(resolve(SITE, "build/sdk-examples/01-minimal.ts"))).toBe(true);
    expect(existsSync(resolve(SITE, "extend/extension-examples/hello.ts"))).toBe(true);
    expect(
      existsSync(resolve(SITE, "extend/extension-examples/ext-template/THIRD-PARTY-NOTICES")),
    ).toBe(true);
    expect(
      existsSync(
        resolve(ROOT, "packages/coding-agent/test/fixtures/extensions/with-deps/package.json"),
      ),
    ).toBe(true);
    expect(readFileSync(resolve(SITE, "build/sdk-examples.md"), "utf8")).not.toContain(
      "packages/coding-agent/examples",
    );
    expect(readFileSync(resolve(SITE, "extend/extension-examples.md"), "utf8")).not.toContain(
      "packages/coding-agent/examples",
    );
  });

  it("keeps the README's public entry points local and truthful", () => {
    expect(README).toContain("standalone terminal coding agent");
    expect(README).toMatch(/`master` is production and releases come from master;/u);
    expect(README).toContain("publishes every package to npm");
    expect(README).toContain("updates the Homebrew formula in this repository");
    expect(README).not.toMatch(/\bjardopi\b/iu);
    for (const link of localMarkdownLinks(README))
      expect(existsSync(resolve(dirname(resolve(ROOT, "README.md")), link))).toBe(true);
  });
});
