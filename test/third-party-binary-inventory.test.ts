import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { THIRD_PARTY_BINARY_CONTRACTS } from "../tooling/third-party-binary-inventory.ts";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

function source(path: string): string {
  return readFileSync(new URL(path, `file://${repositoryRoot}`).pathname, "utf8");
}

describe("third-party binary inventory", () => {
  it("keeps every audited binary on an explicit delivery route", () => {
    expect(THIRD_PARTY_BINARY_CONTRACTS.every((contract) => contract.owner !== "")).toBe(true);
    expect(
      THIRD_PARTY_BINARY_CONTRACTS.filter((contract) => contract.delivery === "owner-decision").map(
        (contract) => contract.ownerDecision,
      ),
    ).toEqual([
      "choose core embedding or a checksummed optional target-asset installer before enabling",
    ]);
  });

  it("embeds the core search binaries and keeps ast-grep's deferred route visible", () => {
    const build = source("scripts/build-binaries.ts");
    const vendor = source("packages/coding-agent/vendor/manifest.json");
    const astScope = source("extensions/sypi-edit/ast-scope.ts");
    const catalog = source("packages/coding-agent/src/core/catalog/index.json");

    expect(build).toContain('const EMBEDDED_TOOLS = ["fd", "rg"] as const');
    expect(vendor).toContain('"ast-grep"');
    expect(astScope).toContain('AST_PARSER_BINARY = "ast-grep"');
    expect(astScope).toContain("missingParserMessage");
    expect(catalog).toContain(
      '"name": "pinned ast-grep optional binary (explicit consent; PATH remains supported)"',
    );
  });

  it("requires a remedy or fallback for each remaining PATH route", () => {
    const debug = source("extensions/sypi-debug/index.ts");
    const skills = source("extensions/sypi-skills/install.ts");
    const tracker = source("packages/extensions/optional/sypi-tracker/index.js");

    expect(debug).toContain('DEFAULT_ADAPTER_BIN = "js-debug-adapter"');
    expect(debug).toContain("SYPI_JS_DEBUG");
    expect(debug).toContain("install vscode-js-debug");
    expect(skills).toContain('exec("gh", ["--version"]');
    expect(skills).toContain("https://api.github.com/search/repositories");
    expect(tracker).toContain(
      "github cli (gh) is not installed - install it, then run: gh auth login",
    );
  });
});
