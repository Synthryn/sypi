import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as TypescriptSync from "typescript/sync";
import type * as TscBinary from "../src/tsc-binary.ts";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => ({ count: 0, missing: false }));
vi.mock("typescript/sync", async (original) => {
  const real = await original<typeof TypescriptSync>();
  return {
    ...real,
    API: class extends real.API {
      constructor(...args: ConstructorParameters<typeof real.API>) {
        spawned.count++;
        super(...args);
      }
    },
  };
});
vi.mock("../src/tsc-binary.ts", async (original) => {
  const real = await original<typeof TscBinary>();
  return { ...real, tscExecutable: () => (spawned.missing ? undefined : real.tscExecutable()) };
});

const { astSearch } = await import("../src/ast-search.ts");
const { DEFAULT_LIMITS } = await import("../src/limits.ts");
const { outline } = await import("../src/outline.ts");
const { propose } = await import("../src/rewrite.ts");
const { repoMap } = await import("../src/repo-map.ts");
const { syntaxBreaks } = await import("../src/syntax.ts");
const { disposeTypescript, syntaxProblems } = await import("../src/ts-client.ts");
const { TSC_MISSING } = await import("../src/tsc-binary.ts");

let workspace = "";
beforeAll(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-ts-client-")));
  writeFileSync(join(workspace, "a.ts"), "export function a() {}\nconsole.log(1);\n");
});
afterAll(() => {
  disposeTypescript();
  rmSync(workspace, { recursive: true, force: true });
});

it("without the native compiler every TypeScript tool says to download it and nothing starts", async () => {
  spawned.missing = true;
  spawned.count = 0;
  const signal = new AbortController().signal;
  expect(await astSearch(workspace, { pattern: "console.log($A)" }, signal)).toMatchObject({
    count: 0,
    message: TSC_MISSING,
  });
  expect(
    await propose(
      workspace,
      { pattern: "console.log($A)", replacement: "$A" },
      DEFAULT_LIMITS,
      signal,
    ),
  ).toMatchObject({ files: [], message: TSC_MISSING });
  await expect(outline(join(workspace, "a.ts"), workspace, DEFAULT_LIMITS)).rejects.toThrow(
    TSC_MISSING,
  );
  expect(await repoMap(workspace, DEFAULT_LIMITS)).toBe("");
  expect(await syntaxBreaks("typescript", "a.ts", "let = ;", {} as never)).toBeUndefined();
  expect(spawned.count).toBe(0);
  spawned.missing = false;
});

it("one compiler process serves every call until it is disposed, then a fresh one starts on demand", () => {
  spawned.count = 0;
  expect(syntaxProblems("a.ts", "let y = ;")).toMatchObject([{ line: 1, endLine: 1 }]);
  expect(syntaxProblems("a.ts", "let ok = 1;\nlet y = ;\n")).toMatchObject([{ line: 2 }]);
  expect(spawned.count).toBe(1);
  disposeTypescript();
  expect(syntaxProblems("a.ts", "let ok = 1;")).toEqual([]);
  expect(spawned.count).toBe(2);
});
