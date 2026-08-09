/**
 * ext-create scaffolder — hermetic. Scaffolds the official template into a
 * temp dir and asserts name validation, command derivation, placeholder
 * replacement, and output structure. No network, no real user state.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  commandNameFromPackage,
  scaffoldExtension,
  validateExtensionName,
} from "../scripts/ext-create.ts";

const temporary: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-ext-create-"));
  temporary.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("validateExtensionName", () => {
  it("accepts a plain lowercase npm name", () => {
    expect(validateExtensionName("my-ext")).toBeUndefined();
  });

  it("rejects an empty name", () => {
    expect(validateExtensionName("")).toBe("name is empty");
  });

  it("rejects uppercase letters", () => {
    expect(validateExtensionName("MyExt")).toMatch(/lowercase/);
  });

  it("rejects scoped names", () => {
    expect(validateExtensionName("@synthryn/my-ext")).toMatch(/scoped/);
    expect(validateExtensionName("my/ext")).toMatch(/scoped/);
  });

  it("rejects a leading dot or underscore", () => {
    expect(validateExtensionName(".hidden")).toMatch(/must not start/);
    expect(validateExtensionName("_private")).toMatch(/must not start/);
  });

  it("rejects npm-reserved names", () => {
    expect(validateExtensionName("node_modules")).toMatch(/reserved/);
    expect(validateExtensionName("favicon.ico")).toMatch(/reserved/);
  });

  it("rejects invalid characters", () => {
    expect(validateExtensionName("my ext")).toMatch(/lowercase/);
    expect(validateExtensionName("my~ext")).toMatch(/lowercase/);
  });
});

describe("commandNameFromPackage", () => {
  it("strips the sypi- prefix", () => {
    expect(commandNameFromPackage("sypi-tally")).toBe("tally");
  });

  it("converts separators to underscores", () => {
    expect(commandNameFromPackage("my-ext")).toBe("my_ext");
    expect(commandNameFromPackage("my.ext")).toBe("my_ext");
    expect(commandNameFromPackage("my_ext")).toBe("my_ext");
  });

  it("guards a leading digit", () => {
    expect(commandNameFromPackage("0x")).toBe("ext_0x");
  });

  it("falls back for a bare sypi name", () => {
    expect(commandNameFromPackage("sypi")).toBe("sypi");
  });
});

describe("scaffoldExtension", () => {
  it("writes the full template with placeholders replaced", () => {
    const target = join(tempDir(), "my-ext");
    const report = scaffoldExtension("my-ext", target);
    expect(report.command).toBe("my_ext");
    expect(report.files.toSorted()).toEqual([
      ".gitignore",
      "LICENSE",
      "README.md",
      "THIRD-PARTY-NOTICES",
      "index.ts",
      "install.sh",
      "package.json",
      "test.ts",
    ]);
    const mode = statSync(join(target, "install.sh")).mode;
    expect(mode & 0o111).toBe(0o111);

    const pkg = JSON.parse(readFileSync(join(target, "package.json"), "utf8")) as {
      name: string;
      version: string;
      sypi: { extensionApi: string; extensions: string[] };
      peerDependencies: Record<string, string>;
    };
    expect(pkg.name).toBe("my-ext");
    expect(pkg.version).toBe("0.0.0");
    expect(pkg.sypi.extensionApi).toBe(">=0.3 <0.4");
    expect(pkg.sypi.extensions).toEqual(["index.ts"]);
    expect(pkg.peerDependencies["@synthryn/sypi-coding-agent"]).toBe("0.5.0");
    expect(pkg.peerDependencies["@synthryn/sypi-tui"]).toBe("0.5.0");
    expect(pkg.peerDependencies["typebox"]).toBe("^1");

    const index = readFileSync(join(target, "index.ts"), "utf8");
    expect(index).toContain('registerCommand("my_ext"');
    expect(index).toContain('name: "my_ext_greet"');
    expect(index).not.toContain("{{");

    expect(readFileSync(join(target, "test.ts"), "utf8")).not.toContain("{{");
    expect(readFileSync(join(target, "README.md"), "utf8")).not.toContain("{{");
  });

  it("replaces placeholders in the harness test", () => {
    const target = join(tempDir(), "sypi-hello");
    scaffoldExtension("sypi-hello", target);
    const test = readFileSync(join(target, "test.ts"), "utf8");
    expect(test).toContain("../../../test/harness.ts");
    expect(test).toContain('commands.has("hello")');
    expect(test).toContain('"hello_greet"');
  });

  it("refuses a non-empty existing target", () => {
    const target = join(tempDir(), "taken");
    mkdirSync(target);
    writeFileSync(join(target, "existing.txt"), "x");
    expect(() => scaffoldExtension("taken", target)).toThrow(/not empty/);
  });

  it("scaffolds into an empty existing target", () => {
    const target = join(tempDir(), "empty-ok");
    mkdirSync(target);
    scaffoldExtension("empty-ok", target);
    expect(readdirSync(target).toSorted()).toEqual([
      ".gitignore",
      "LICENSE",
      "README.md",
      "THIRD-PARTY-NOTICES",
      "index.ts",
      "install.sh",
      "package.json",
      "test.ts",
    ]);
  });

  it("rejects an invalid name without touching the target", () => {
    const target = join(tempDir(), "target");
    expect(() => scaffoldExtension("Bad Name", target)).toThrow(/invalid extension name/);
    expect(existsSync(target)).toBe(false);
  });
});
