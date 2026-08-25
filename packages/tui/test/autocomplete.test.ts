import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it, test } from "node:test";
import { type PaletteSlashCommand, CombinedAutocompleteProvider } from "../src/autocomplete.ts";

const resolveFdPath = (): string | null => {
  const command = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(command, ["fd"], { encoding: "utf-8" });
  if (result.status !== 0 || !result.stdout) {
    return null;
  }

  const firstLine = result.stdout.split(/\r?\n/).find(Boolean);
  return firstLine ? firstLine.trim() : null;
};

type FolderStructure = {
  dirs?: string[];
  files?: Record<string, string>;
};

const setupFolder = (baseDir: string, structure: FolderStructure = {}): void => {
  const dirs = structure.dirs ?? [];
  const files = structure.files ?? {};

  dirs.forEach((dir) => {
    mkdirSync(join(baseDir, dir), { recursive: true });
  });
  Object.entries(files).forEach(([filePath, contents]) => {
    const fullPath = join(baseDir, filePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, contents);
  });
};

const fdPath = resolveFdPath();
const isFdInstalled = Boolean(fdPath);

const requireFdPath = (): string => {
  if (!fdPath) {
    throw new Error("fd is not available");
  }
  return fdPath;
};

const getSuggestions = (
  provider: CombinedAutocompleteProvider,
  lines: string[],
  cursorLine: number,
  cursorCol: number,
  force: boolean = false,
) =>
  provider.getSuggestions(lines, cursorLine, cursorCol, {
    signal: new AbortController().signal,
    force,
  });

const normalizeSuggestions = (result: Awaited<ReturnType<typeof getSuggestions>>) =>
  (result?.items ?? []).map((item) => `${item.label} :: ${item.description ?? ""}`).toSorted();

void describe("CombinedAutocompleteProvider", () => {
  void it("renders built-in and extension command rows without source markers", async () => {
    const commands: PaletteSlashCommand[] = [
      {
        candidate: {
          kind: "command",
          id: "core:help",
          displayLabel: "help",
          invocationText: "help",
          source: "core",
          inlineHint: "show help",
        },
      },
      {
        candidate: {
          kind: "extension",
          id: "extension:temporary:deploy",
          displayLabel: "deploy",
          invocationText: "deploy",
          source: "t",
          inlineHint: "ship app",
        },
      },
    ];
    const provider = new CombinedAutocompleteProvider(commands, "/tmp");
    const result = await getSuggestions(provider, ["/"], 0, 1);

    assert.deepStrictEqual(
      result?.items.map(({ label, description }) => ({ label, description })),
      [
        { label: "help", description: "show help" },
        { label: "deploy", description: "ship app" },
      ],
    );
  });

  void describe("slash command aliases", () => {
    const commands: PaletteSlashCommand[] = [
      {
        candidate: {
          kind: "command",
          id: "core:exit",
          displayLabel: "exit",
          invocationText: "exit",
          source: "core",
          aliases: ["quit"],
          inlineHint: "leave the app",
        },
      },
      {
        candidate: {
          kind: "command",
          id: "core:model",
          displayLabel: "model",
          invocationText: "model",
          source: "core",
          aliases: ["models"],
          argumentHint: "<provider/model>",
          inlineHint: "choose a model",
        },
      },
    ];
    const provider = new CombinedAutocompleteProvider(commands, "/tmp");

    void it("shows the canonical row when typing an alias", async () => {
      const result = await getSuggestions(provider, ["/quit"], 0, 5);
      assert.deepStrictEqual(
        result?.items.map(({ value, label, description }) => ({ value, label, description })),
        [{ value: "exit", label: "exit", description: "leave the app via /quit" }],
      );
    });

    void it("inserts the canonical invocation on completion", async () => {
      const result = await getSuggestions(provider, ["/quit"], 0, 5);
      assert.ok(result);
      const firstItem = result.items[0];
      assert.ok(firstItem, "expected at least one suggestion");
      const applied = provider.applyCompletion(["/quit"], 0, 5, firstItem, result.prefix);
      assert.deepStrictEqual(applied.lines, ["/exit "]);
      assert.strictEqual(applied.cursorCol, 6);
    });

    void it("keeps the canonical row free of alias hints when matched directly", async () => {
      const result = await getSuggestions(provider, ["/exit"], 0, 5);
      assert.deepStrictEqual(
        result?.items.map(({ value, label, description }) => ({ value, label, description })),
        [{ value: "exit", label: "exit", description: "leave the app" }],
      );
    });

    void it("annotates an aliased command with its alias while typing it", async () => {
      const result = await getSuggestions(provider, ["/models"], 0, 7);
      assert.deepStrictEqual(
        result?.items.map(({ value, label, description }) => ({ value, label, description })),
        [
          {
            value: "model",
            label: "model",
            description: "<provider/model> choose a model via /models",
          },
        ],
      );
    });
  });

  void it("keeps a hidden route out of the palette while completing its arguments", async () => {
    const commands: PaletteSlashCommand[] = [
      {
        candidate: {
          kind: "command",
          id: "core:profile-route",
          displayLabel: "profile",
          invocationText: "profile",
          source: "core",
        },
        hiddenFromCommandPalette: true,
        getArgumentCompletions: (prefix) =>
          prefix === "w" ? [{ value: "work", label: "work" }] : null,
      },
    ];
    const provider = new CombinedAutocompleteProvider(commands, "/tmp");

    const palette = await getSuggestions(provider, ["/pro"], 0, 4);
    const argumentsResult = await getSuggestions(provider, ["/profile w"], 0, 10);

    assert.strictEqual(palette, null);
    assert.deepStrictEqual(
      argumentsResult?.items.map((item) => item.value),
      ["work"],
    );
  });

  void describe("extractPathPrefix", () => {
    void it("extracts / from 'hey /' when forced", async () => {
      const provider = new CombinedAutocompleteProvider([], "/tmp");
      const lines = ["hey /"];
      const cursorLine = 0;
      const cursorCol = 5; // After the "/"

      const result = await getSuggestions(provider, lines, cursorLine, cursorCol, true);

      assert.notEqual(result, null, "Should return suggestions for root directory");
      if (result) {
        assert.strictEqual(result.prefix, "/", "Prefix should be '/'");
      }
    });

    void it("extracts absolute path prefix when forced", async () => {
      // Complete against a temp directory with a known entry so the
      // result is deterministic across platforms (an "/A" path resolves
      // against the filesystem root, whose "A*" entries vary per OS).
      const rootDir = mkdtempSync(join(tmpdir(), "pi-autocomplete-root-"));
      try {
        writeFileSync(join(rootDir, "Alpha.txt"), "content");
        const provider = new CombinedAutocompleteProvider([], rootDir);

        const absolutePrefix = join(rootDir, "A");
        const result = await getSuggestions(
          provider,
          [absolutePrefix],
          0,
          absolutePrefix.length,
          true,
        );

        assert.notEqual(result, null, "Should return suggestions for the absolute path prefix");
        assert.strictEqual(
          result?.prefix,
          absolutePrefix,
          "Prefix should preserve the full absolute path",
        );
        assert.deepStrictEqual(
          result?.items.map((item) => item.value),
          [join(rootDir, "Alpha.txt")],
        );
      } finally {
        rmSync(rootDir, { recursive: true, force: true });
      }
    });

    void it("does not trigger for slash commands", async () => {
      const provider = new CombinedAutocompleteProvider([], "/tmp");
      const lines = ["/model"];
      const cursorLine = 0;
      const cursorCol = 6; // After "model"

      const result = await getSuggestions(provider, lines, cursorLine, cursorCol, true);

      assert.strictEqual(result, null, "Should not trigger for slash commands");
    });

    void it("triggers for absolute paths after slash command argument", async () => {
      const provider = new CombinedAutocompleteProvider([], "/tmp");
      const lines = ["/command /"];
      const cursorLine = 0;
      const cursorCol = 10; // After the second "/"

      const result = await getSuggestions(provider, lines, cursorLine, cursorCol, true);

      assert.notEqual(result, null, "Should trigger for absolute paths in command arguments");
      if (result) {
        assert.strictEqual(result.prefix, "/", "Prefix should be '/'");
      }
    });
  });

  void describe("fd @ file suggestions", { skip: !isFdInstalled }, () => {
    let rootDir = "";
    let baseDir = "";
    let outsideDir = "";

    beforeEach(() => {
      rootDir = mkdtempSync(join(tmpdir(), "pi-autocomplete-root-"));
      baseDir = join(rootDir, "cwd");
      outsideDir = join(rootDir, "outside");
      mkdirSync(baseDir, { recursive: true });
      mkdirSync(outsideDir, { recursive: true });
    });

    afterEach(() => {
      rmSync(rootDir, { recursive: true, force: true });
    });

    void test("returns all files and folders for empty @ query", async () => {
      setupFolder(baseDir, {
        dirs: ["src"],
        files: {
          "README.md": "readme",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value).toSorted();
      assert.deepStrictEqual(values, ["@README.md", "@src/"].toSorted());
    });

    void test("matches file with extension in query", async () => {
      setupFolder(baseDir, {
        files: {
          "file.txt": "content",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@file.txt";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes("@file.txt"));
    });

    void test("filters are case insensitive", async () => {
      setupFolder(baseDir, {
        dirs: ["src"],
        files: {
          "README.md": "readme",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@re";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value).toSorted();
      assert.deepStrictEqual(values, ["@README.md"]);
    });

    void test("ranks directories before files", async () => {
      setupFolder(baseDir, {
        dirs: ["src"],
        files: {
          "src.txt": "text",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@src";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const firstValue = result?.items[0]?.value;
      const hasSrcFile = result?.items?.some((item) => item.value === "@src.txt");
      assert.strictEqual(firstValue, "@src/");
      assert.ok(hasSrcFile);
    });

    void test("returns nested file paths", async () => {
      setupFolder(baseDir, {
        files: {
          "src/index.ts": "export {};\n",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@index";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes("@src/index.ts"));
    });

    void test("matches deeply nested paths", async () => {
      setupFolder(baseDir, {
        files: {
          "packages/tui/src/autocomplete.ts": "export {};",
          "packages/ai/src/autocomplete.ts": "export {};",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@tui/src/auto";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes("@packages/tui/src/autocomplete.ts"));
      assert.ok(!values?.includes("@packages/ai/src/autocomplete.ts"));
    });

    void test("matches directory in middle of path with --full-path", async () => {
      setupFolder(baseDir, {
        files: {
          "src/components/Button.tsx": "export {};",
          "src/utils/helpers.ts": "export {};",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@components/";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes("@src/components/Button.tsx"));
      assert.ok(!values?.includes("@src/utils/helpers.ts"));
    });

    void test("scopes fuzzy search to relative directories and searches recursively", async () => {
      setupFolder(outsideDir, {
        files: {
          "nested/alpha.ts": "export {};",
          "nested/deeper/also-alpha.ts": "export {};",
          "nested/deeper/zzz.ts": "export {};",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@../outside/a";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes("@../outside/nested/alpha.ts"));
      assert.ok(values?.includes("@../outside/nested/deeper/also-alpha.ts"));
      assert.ok(!values?.includes("@../outside/nested/deeper/zzz.ts"));
    });

    void test("quotes paths with spaces for @ suggestions", async () => {
      setupFolder(baseDir, {
        dirs: ["my folder"],
        files: {
          "my folder/test.txt": "content",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@my";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes('@"my folder/"'));
    });

    void test("includes hidden paths but excludes .git", async () => {
      setupFolder(baseDir, {
        dirs: [".pi", ".github", ".git"],
        files: {
          ".pi/config.json": "{}",
          ".github/workflows/ci.yml": "name: ci",
          ".git/config": "[core]",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value) ?? [];
      assert.ok(values.includes("@.pi/"));
      assert.ok(values.includes("@.github/"));
      assert.ok(!values.some((value) => value === "@.git" || value.startsWith("@.git/")));
    });

    void test("follows symlinked directories for fuzzy @ search", async () => {
      setupFolder(baseDir, {
        files: {
          "dir/some_file.txt": "real",
        },
      });
      setupFolder(outsideDir, {
        files: {
          "some_file.txt": "symlinked",
        },
      });
      symlinkSync("../outside", join(baseDir, "symlinked_dir"));

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@some";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value) ?? [];
      assert.ok(values.includes("@dir/some_file.txt"));
      assert.ok(values.includes("@symlinked_dir/some_file.txt"));
    });

    void test("returns symlinked directories when matching their name", async () => {
      setupFolder(outsideDir, {
        files: {
          "nested/file.txt": "symlinked",
        },
      });
      symlinkSync("../outside", join(baseDir, "symlinked_dir"));

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@symlinked";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value) ?? [];
      assert.ok(values.includes("@symlinked_dir/"));
    });

    void test("returns symlinked files without requiring type l", async () => {
      setupFolder(baseDir, {
        files: {
          "original.txt": "content",
        },
      });
      const linkPath = join(baseDir, "link.txt");
      symlinkSync("original.txt", linkPath);

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = "@link";
      const result = await getSuggestions(provider, [line], 0, line.length);

      const values = result?.items.map((item) => item.value) ?? [];
      assert.ok(values.includes("@link.txt"));
    });

    void test("returns the same @ suggestions when the cwd path contains the query", async () => {
      const normalBaseDir = join(rootDir, "cwd-normal");
      const queryInPathBaseDir = join(rootDir, "cwd-plan-repro");
      mkdirSync(normalBaseDir, { recursive: true });
      mkdirSync(queryInPathBaseDir, { recursive: true });

      const structure = {
        dirs: ["packages/coding-agent/test/fixtures/extensions/plan-mode"],
        files: {
          "packages/coding-agent/test/fixtures/extensions/plan-mode/README.md": "readme",
          "packages/tui/docs/plan.md": "plan",
        },
      };
      setupFolder(normalBaseDir, structure);
      setupFolder(queryInPathBaseDir, structure);

      const query = "@plan";
      const normalProvider = new CombinedAutocompleteProvider([], normalBaseDir, requireFdPath());
      const queryInPathProvider = new CombinedAutocompleteProvider(
        [],
        queryInPathBaseDir,
        requireFdPath(),
      );

      const normalResult = await getSuggestions(normalProvider, [query], 0, query.length);
      const queryInPathResult = await getSuggestions(queryInPathProvider, [query], 0, query.length);

      assert.deepStrictEqual(
        normalizeSuggestions(queryInPathResult),
        normalizeSuggestions(normalResult),
      );
      assert.ok(
        normalizeSuggestions(normalResult).includes(
          "plan-mode/ :: packages/coding-agent/test/fixtures/extensions/plan-mode",
        ),
      );
      assert.ok(
        normalizeSuggestions(normalResult).includes("plan.md :: packages/tui/docs/plan.md"),
      );
    });

    void test("continues autocomplete inside quoted @ paths", async () => {
      setupFolder(baseDir, {
        files: {
          "my folder/test.txt": "content",
          "my folder/other.txt": "content",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = '@"my folder/"';
      const result = await getSuggestions(provider, [line], 0, line.length - 1);

      assert.notEqual(result, null, "Should return suggestions for quoted folder path");
      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes('@"my folder/test.txt"'));
      assert.ok(values?.includes('@"my folder/other.txt"'));
    });

    void test("applies quoted @ completion without duplicating closing quote", async () => {
      setupFolder(baseDir, {
        files: {
          "my folder/test.txt": "content",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
      const line = '@"my folder/te"';
      const cursorCol = line.length - 1;
      const result = await getSuggestions(provider, [line], 0, cursorCol);

      assert.notEqual(result, null, "Should return suggestions for quoted @ path");
      const item = result?.items.find((entry) => entry.value === '@"my folder/test.txt"');
      assert.ok(item, "Should find test.txt suggestion");
      assert.ok(result);

      const applied = provider.applyCompletion([line], 0, cursorCol, item, result.prefix);
      assert.strictEqual(applied.lines[0], '@"my folder/test.txt" ');
    });
  });

  void describe("dot-slash path completion", () => {
    let baseDir = "";

    beforeEach(() => {
      baseDir = mkdtempSync(join(tmpdir(), "pi-autocomplete-"));
    });

    afterEach(() => {
      rmSync(baseDir, { recursive: true, force: true });
    });

    void test("preserves ./ prefix when completing paths", async () => {
      setupFolder(baseDir, {
        files: {
          "update.sh": "#!/bin/bash",
          "utils.ts": "export {};",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir);
      const line = "./up";
      const result = await getSuggestions(provider, [line], 0, line.length, true);

      assert.notEqual(result, null, "Should return suggestions for ./ path");
      const values = result?.items.map((item) => item.value);
      assert.ok(
        values?.includes("./update.sh"),
        `Expected ./update.sh in ${JSON.stringify(values)}`,
      );
    });

    void test("preserves ./ prefix for directory completions", async () => {
      setupFolder(baseDir, {
        dirs: ["src"],
        files: {
          "src/index.ts": "export {};",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir);
      const line = "./sr";
      const result = await getSuggestions(provider, [line], 0, line.length, true);

      assert.notEqual(result, null, "Should return suggestions for ./ directory path");
      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes("./src/"), `Expected ./src/ in ${JSON.stringify(values)}`);
    });
  });

  void describe("quoted path completion", () => {
    let baseDir = "";

    beforeEach(() => {
      baseDir = mkdtempSync(join(tmpdir(), "pi-autocomplete-"));
    });

    afterEach(() => {
      rmSync(baseDir, { recursive: true, force: true });
    });

    void test("quotes paths with spaces for direct completion", async () => {
      setupFolder(baseDir, {
        dirs: ["my folder"],
        files: {
          "my folder/test.txt": "content",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir);
      const line = "my";
      const result = await getSuggestions(provider, [line], 0, line.length, true);

      assert.notEqual(result, null, "Should return suggestions for path completion");
      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes('"my folder/"'));
    });

    void test("continues completion inside quoted paths", async () => {
      setupFolder(baseDir, {
        files: {
          "my folder/test.txt": "content",
          "my folder/other.txt": "content",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir);
      const line = '"my folder/"';
      const result = await getSuggestions(provider, [line], 0, line.length - 1, true);

      assert.notEqual(result, null, "Should return suggestions for quoted folder path");
      const values = result?.items.map((item) => item.value);
      assert.ok(values?.includes('"my folder/test.txt"'));
      assert.ok(values?.includes('"my folder/other.txt"'));
    });

    void test("applies quoted completion without duplicating closing quote", async () => {
      setupFolder(baseDir, {
        files: {
          "my folder/test.txt": "content",
        },
      });

      const provider = new CombinedAutocompleteProvider([], baseDir);
      const line = '"my folder/te"';
      const cursorCol = line.length - 1;
      const result = await getSuggestions(provider, [line], 0, cursorCol, true);

      assert.notEqual(result, null, "Should return suggestions for quoted path");
      const item = result?.items.find((entry) => entry.value === '"my folder/test.txt"');
      assert.ok(item, "Should find test.txt suggestion");
      assert.ok(result);

      const applied = provider.applyCompletion([line], 0, cursorCol, item, result.prefix);
      assert.strictEqual(applied.lines[0], '"my folder/test.txt"');
    });
  });
});
