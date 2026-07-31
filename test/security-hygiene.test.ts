/**
 * Security-hygiene gate, enforced: no `eval`, no `new Function`, and no
 * `node:vm` outside test files — three ways to run a string as code that a
 * dynamic-content or plugin feature could smuggle an injection through. No
 * `preinstall`/`install`/`postinstall` script in any `package.json` either —
 * an install script runs unreviewed code on every `npm install`.
 *
 * Inherited source is outside our style rules until it is deliberately
 * adopted, the same boundary the linter, formatter, and glyph policy already
 * draw.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const INHERITED = "packages/";
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".cjs", ".mjs"];
const VM_IMPORT_PATTERN = /(?:from\s+|require\s*\(\s*)["'](?:node:)?vm["']/;

function isTestFile(file: string): boolean {
  return file.endsWith(".test.ts") || /(^|\/)extensions\/[^/]+\/test\.ts$/.test(file);
}

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files"], { encoding: "utf8", cwd: process.cwd() })
    .trim()
    .split("\n")
    .filter((f) => !f.startsWith(INHERITED));
}

function sourceFiles(): string[] {
  return trackedFiles().filter(
    (f) => SOURCE_EXTENSIONS.some((ext) => f.endsWith(ext)) && !isTestFile(f),
  );
}

function offenders(files: readonly string[], pattern: RegExp): string[] {
  const out: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    text.split("\n").forEach((line, i) => {
      if (pattern.test(line)) out.push(`${file}:${i + 1} — ${line.trim()}`);
    });
  }
  return out;
}

describe("security hygiene", () => {
  it("scans TSX and JSX and catches spaced vm require calls", () => {
    expect(SOURCE_EXTENSIONS).toContain(".tsx");
    expect(SOURCE_EXTENSIONS).toContain(".jsx");
    expect(VM_IMPORT_PATTERN.test('require ( "node:vm" )')).toBe(true);
  });

  it("no eval() outside test files", () => {
    const bad = offenders(sourceFiles(), /\beval\(/);
    expect(bad, `eval() runs a string as code — find another way.\n\n${bad.join("\n")}`).toEqual(
      [],
    );
  });

  it("no `new Function(...)` outside test files", () => {
    const bad = offenders(sourceFiles(), /\bnew Function\(/);
    expect(
      bad,
      `new Function() runs a string as code, same risk as eval().\n\n${bad.join("\n")}`,
    ).toEqual([]);
  });

  it("no node:vm outside test files", () => {
    const bad = offenders(sourceFiles(), VM_IMPORT_PATTERN);
    expect(
      bad,
      `node:vm executes untrusted code in-process — sandbox out-of-process instead (see sypi-sandbox).\n\n${bad.join("\n")}`,
    ).toEqual([]);
  });

  it("no preinstall/install/postinstall script in any package.json", () => {
    const bad: string[] = [];
    for (const file of trackedFiles().filter((f) => /(^|\/)package\.json$/.test(f))) {
      let manifest: { scripts?: Record<string, string> };
      try {
        manifest = JSON.parse(readFileSync(file, "utf8")) as { scripts?: Record<string, string> };
      } catch {
        continue;
      }
      for (const hook of ["preinstall", "install", "postinstall"]) {
        if (manifest.scripts?.[hook] !== undefined) bad.push(`${file}: ${hook}`);
      }
    }
    expect(
      bad,
      `An install script runs unreviewed code on every npm install.\n\n${bad.join("\n")}`,
    ).toEqual([]);
  });
});
