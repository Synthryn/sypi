import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { satisfiesPin, type VendorReceipt } from "../scripts/fetch-vendor-binaries.ts";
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
    const astScope = source("packages/extensions/optional/sypi-ast-edit/optional-tool.js");
    const catalog = source("packages/coding-agent/src/core/catalog/index.json");

    expect(build).toContain('const EMBEDDED_TOOLS = ["fd", "rg"] as const');
    expect(vendor).toContain('"ast-grep"');
    expect(astScope).toContain("OPTIONAL_AST_GREP_TARGETS");
    expect(astScope).toContain('version: "0.45.0"');
    expect(astScope).toContain("astGrepInstallRemedy");
    expect(catalog).toContain(
      '"name": "pinned ast-grep optional binary (explicit consent; PATH remains supported)"',
    );
  });

  describe("vendored binary pin", () => {
    const PINNED = { version: "10.4.2", asset: "fd.tar.gz", sha256: "a".repeat(64) } as const;
    const DIGEST = "b".repeat(64);
    const RECEIPT: VendorReceipt = {
      version: PINNED.version,
      asset: PINNED.asset,
      assetSha256: PINNED.sha256,
      binarySha256: DIGEST,
    };

    it("keeps a binary only when its receipt and bytes both match the pin", () => {
      expect(satisfiesPin(RECEIPT, PINNED, DIGEST)).toBe(true);
    });

    it.each([
      ["no receipt", undefined, DIGEST],
      ["an unreadable binary", RECEIPT, undefined],
      ["different bytes on disk", RECEIPT, "c".repeat(64)],
      ["a superseded version", { ...RECEIPT, version: "10.3.0" }, DIGEST],
      ["a different asset", { ...RECEIPT, asset: "fd.zip" }, DIGEST],
      ["a different archive digest", { ...RECEIPT, assetSha256: "d".repeat(64) }, DIGEST],
    ])("re-fetches on %s", (_name, receipt, digest) => {
      expect(satisfiesPin(receipt, PINNED, digest)).toBe(false);
    });
  });

  it("requires a remedy or fallback for each remaining PATH route", () => {
    const skills = source("packages/extensions/core/sypi-skills/install.ts");
    const tracker = source("packages/extensions/optional/sypi-tracker/index.js");

    expect(skills).toContain('exec("gh", ["--version"]');
    expect(skills).toContain("https://api.github.com/search/repositories");
    expect(tracker).toContain(
      "github cli (gh) is not installed - install it, then run: gh auth login",
    );
  });
});
