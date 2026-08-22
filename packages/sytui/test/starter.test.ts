import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";
import { generateSytuiStarter, type SytuiStarterOptions } from "../src/starter.ts";

function temporaryRoot(): string {
  return mkdtempSync(join(tmpdir(), "sytui-starter-test-"));
}

function cleanup(path: string): void {
  rmSync(path, { force: true, recursive: true });
}

function readGeneratedFiles(directory: string, files: readonly string[]): readonly string[] {
  return files.map((file) => readFileSync(join(directory, file), "utf8"));
}

describe("sytui starter", () => {
  it("writes a deterministic strict TSX app with a responsive shell", () => {
    const root = temporaryRoot();
    const first = join(root, "first");
    const second = join(root, "second");
    try {
      const firstResult = generateSytuiStarter({ directory: first, name: "demo-terminal" });
      const secondResult = generateSytuiStarter({ directory: second, name: "demo-terminal" });

      expect(firstResult.packageName).toBe("demo-terminal");
      expect(firstResult.files).toEqual([
        "package.json",
        "tsconfig.json",
        "README.md",
        ".gitignore",
        "src/app.tsx",
        "src/main.tsx",
        "test/app.test.mjs",
      ]);
      expect(secondResult.files).toEqual(firstResult.files);
      expect(readGeneratedFiles(first, firstResult.files)).toEqual(
        readGeneratedFiles(second, secondResult.files),
      );

      const manifest = readRecord(join(first, "package.json"));
      expect(manifest.dependencies).toEqual({
        "@sytui/testing": "0.0.0",
        sytui: "0.0.0",
      });
      expect(manifest.scripts).toEqual({
        build: "tsc -p tsconfig.json",
        start: "node dist/main.js",
        test: "npm run build && node --test test/app.test.mjs",
        check: "npm test",
      });
      const tsconfig = readRecord(join(first, "tsconfig.json"));
      expect(tsconfig.compilerOptions).toMatchObject({
        strict: true,
        jsx: "react-jsx",
        jsxImportSource: "sytui",
      });
      const source = readFileSync(join(first, "src/app.tsx"), "utf8");
      expect(source).toContain("<AppShell");
      expect(source).toContain("columns={columns}");
      expect(source).toContain("<StatusBar");
      expect(source).toContain("<Tabs");
      expect(source).toContain("<Input");
      expect(source).toContain("createAppSource");
      expect(source).toContain("starter.navigate");
      expect(source).toContain("disposeStarter");
      expect(source).toContain("columns < 48");
      expect(source).toContain('from "sytui/ui"');
      expect(source).not.toMatch(/@sytui\//u);
      expect(readFileSync(join(first, "src/main.tsx"), "utf8")).not.toMatch(/@sytui\//u);

      const readme = readFileSync(join(first, "README.md"), "utf8");
      expect(readme).toContain("npm install --offline --ignore-scripts");
      expect(readme).toContain('"$PACK_DIR"/sytui-*.tgz');
      expect(readme).toContain('npm --prefix "$SYPI_ROOT/packages/$package" run build --silent');
      expect(readme).toContain("private incubation software");
      expect(readme).toContain("`sytui/ui`");
      expect(readme).toContain("`@sytui/testing`");
      expect(readme).toContain("npm test");
      expect(readme).not.toMatch(/@sytui\/(?!testing\b)/u);
      expect(readme).not.toMatch(/^npm install$/mu);
    } finally {
      cleanup(root);
    }
  });

  it("rejects traversal, invalid names, and non-empty destinations", () => {
    const root = temporaryRoot();
    try {
      const cases: readonly [SytuiStarterOptions, string][] = [
        [{ directory: `${root}/../escape` }, "starter-path-traversal"],
        [{ directory: join(root, "name-escape"), name: "../escape" }, "starter-path-traversal"],
        [{ directory: join(root, "bad name") }, "starter-invalid-name"],
      ];
      for (const [options, code] of cases) {
        expect(() => generateSytuiStarter(options)).toThrowError(expect.objectContaining({ code }));
      }

      const occupied = join(root, "occupied");
      const occupiedFile = join(occupied, "keep.txt");
      const result = generateSytuiStarter({ directory: occupied, name: "occupied" });
      expect(result.files).toHaveLength(7);
      writeFileSync(occupiedFile, "keep\n");
      expect(() => generateSytuiStarter({ directory: occupied, name: "occupied" })).toThrowError(
        expect.objectContaining({ code: "starter-directory-not-empty" }),
      );
      expect(readFileSync(occupiedFile, "utf8")).toBe("keep\n");
    } finally {
      cleanup(root);
    }
  });
});

function readRecord(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`expected a JSON object in ${path}`);
  }
  return value;
}
