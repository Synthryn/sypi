import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearExtensionApiCache,
  extensionApiRefusal,
  satisfiesExtensionApi,
} from "../src/core/extension-api-gate.ts";

function writeManifest(dir: string, value: unknown): void {
  writeFileSync(join(dir, "package.json"), JSON.stringify(value), "utf-8");
}

describe("extension api gate", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sypi-extension-api-"));
    clearExtensionApiCache();
  });

  afterEach(() => {
    clearExtensionApiCache();
    rmSync(root, { recursive: true, force: true });
  });

  it("accepts a compatible sypi extension-api declaration", () => {
    const source = join(root, "src");
    mkdirSync(source);
    writeManifest(root, {
      sypi: { extensionApi: ">=0.1 <1.0", extensions: ["src/index.ts"] },
    });

    expect(extensionApiRefusal(join(source, "index.ts"), "example")).toBeUndefined();
  });

  it.each([
    [{}, "does not declare sypi.extensionApi"],
    [{ sypi: null }, "invalid sypi.extensionApi"],
    [{ sypi: [] }, "invalid sypi.extensionApi"],
    [{ sypi: { extensionApi: "", extensions: ["index.ts"] } }, "invalid sypi.extensionApi"],
    [{ sypi: { extensionApi: 1, extensions: ["index.ts"] } }, "invalid sypi.extensionApi"],
    [
      { sypi: { extensionApi: ">=0.1 || <1.0", extensions: ["index.ts"] } },
      "invalid sypi.extensionApi",
    ],
    [{ sypi: { extensionApi: ">=1.0", extensions: ["index.ts"] } }, "needs extension api >=1.0"],
  ])("refuses absent, malformed, or incompatible metadata: %#", (manifest, message) => {
    writeManifest(root, manifest);

    expect(extensionApiRefusal(join(root, "index.ts"), "example")).toContain(message);
  });

  it.each(["pi", "piConfig", "sypiConfig"])(
    "refuses legacy %s metadata with an owned-field remedy",
    (legacyNamespace) => {
      writeManifest(root, { [legacyNamespace]: { extensionApi: "0.1", extensions: ["index.ts"] } });

      const refusal = extensionApiRefusal(join(root, "index.ts"), "example");
      expect(refusal).toContain("legacy manifest namespace");
      expect(refusal).toContain("remove pi, piConfig, or sypiConfig");
      expect(refusal).toContain("declare sypi.extensionApi");
    },
  );

  it("compares versions beyond Number's safe integer range exactly", () => {
    const huge = "90071992547409931234567890.90071992547409931234567890";

    expect(satisfiesExtensionApi(huge, `>=${huge}`)).toBe(true);
    expect(
      satisfiesExtensionApi(huge, ">90071992547409931234567890.90071992547409931234567890"),
    ).toBe(false);
    expect(satisfiesExtensionApi(huge, "<90071992547409931234567891.0")).toBe(true);
  });

  it("re-reads a changed declaration after the cache is cleared", () => {
    writeManifest(root, { sypi: { extensionApi: ">=1.0", extensions: ["index.ts"] } });
    const entry = join(root, "index.ts");

    expect(extensionApiRefusal(entry, "example")).toContain("needs extension api >=1.0");
    writeManifest(root, { sypi: { extensionApi: "0.2", extensions: ["index.ts"] } });
    expect(extensionApiRefusal(entry, "example")).toContain("needs extension api >=1.0");

    clearExtensionApiCache();
    expect(extensionApiRefusal(entry, "example")).toBeUndefined();
  });

  it("does not inherit a contract through a nearer unrelated package", () => {
    writeManifest(root, {
      sypi: { extensionApi: "0.2", extensions: ["nested/index.ts"] },
    });
    const nested = join(root, "nested");
    mkdirSync(nested);
    writeManifest(nested, { name: "unrelated-package" });

    expect(extensionApiRefusal(join(nested, "index.ts"), "nested")).toContain(
      "does not declare sypi.extensionApi",
    );
  });
});
