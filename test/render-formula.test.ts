import { describe, expect, it } from "vitest";
import { parseChecksums, renderFormula } from "../tooling/release/render-formula.ts";

const ASSETS = ["sypi-darwin-arm64", "sypi-darwin-x64", "sypi-linux-arm64", "sypi-linux-x64"];

function checksums(): string {
  return ASSETS.map((asset, index) => `${String(index + 1).repeat(64)}  ${asset}`).join("\n");
}

describe("parseChecksums", () => {
  it("reads digest and name pairs", () => {
    const digests = parseChecksums(checksums());
    expect(digests.get("sypi-darwin-arm64")).toBe("1".repeat(64));
    expect(digests.size).toBe(4);
  });

  it("accepts the binary-mode asterisk and ignores noise", () => {
    const digests = parseChecksums(`${"a".repeat(64)} *sypi-linux-x64\nnot a checksum line\n`);
    expect(digests.get("sypi-linux-x64")).toBe("a".repeat(64));
    expect(digests.size).toBe(1);
  });
});

describe("renderFormula", () => {
  it("carries the release version, every asset URL and every digest", () => {
    const formula = renderFormula("v1.2.3", parseChecksums(checksums()));
    expect(formula).toContain('version "1.2.3"');
    for (const asset of ASSETS) {
      expect(formula).toContain(`/releases/download/v1.2.3/${asset}`);
    }
    expect(formula).toContain(
      'sha256 "1111111111111111111111111111111111111111111111111111111111111111"',
    );
    expect(formula).toContain('bin.install Dir["sypi-*"].first => "sypi"');
  });

  it("accepts a version with or without the tag prefix", () => {
    expect(renderFormula("1.2.3", parseChecksums(checksums()))).toContain(
      "/releases/download/v1.2.3/",
    );
  });

  it("balances every block it opens", () => {
    const lines = renderFormula("v1.2.3", parseChecksums(checksums())).split("\n");
    const opens = lines.filter((line) => /\bdo$|^class |^def /u.test(line.trim())).length;
    const closes = lines.filter((line) => line.trim() === "end").length;
    expect(closes).toBe(opens);
  });

  it("refuses to render a release that is missing a platform", () => {
    const partial = parseChecksums(`${"b".repeat(64)}  sypi-darwin-arm64`);
    expect(() => renderFormula("v1.2.3", partial)).toThrow(/no digest for sypi-darwin-x64/u);
  });
});
