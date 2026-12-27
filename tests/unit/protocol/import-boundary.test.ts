import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

const runtimeMessage = "The headless runtime must not import the TUI or SyTUI packages.";
const clientMessage =
  "Clients must use public SyTUI package exports, not private or built-file paths.";

function writeFixture(root: string, path: string, source: string): string {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  return file;
}

// Runs the real linter on fixtures: the no-restricted-imports overrides must deny and permit these.
it("lint rejects private presentation imports and permits public ones", () => {
  const root = resolve(process.cwd());
  const fixtureRoot = mkdtempSync(join(realpathSync(tmpdir()), "sypi-import-boundary-"));
  try {
    const fixtureFiles = [
      writeFixture(
        fixtureRoot,
        "packages/protocol/src/session-contract.ts",
        "export const protocol = true;\n",
      ),
      writeFixture(
        fixtureRoot,
        "apps/sypi/src/client-view.tsx",
        "export const ClientView = null;\n",
      ),
      writeFixture(
        fixtureRoot,
        "packages/runtime/src/runtime-import.ts",
        [
          'import * as protocol from "../../protocol/src/session-contract.ts";',
          'import * as clientView from "../../../apps/sypi/src/client-view.tsx";',
          'import * as ui from "@synthryn/sytui/ui";',
          "export { protocol, clientView, ui };",
        ].join("\n"),
      ),
      writeFixture(
        fixtureRoot,
        "packages/runtime/src/runtime-reexport.ts",
        'export * from "../../../apps/sypi/src/client-view.tsx";\n',
      ),
      writeFixture(
        fixtureRoot,
        "apps/sypi/src/client-imports.ts",
        [
          'import * as framework from "@synthryn/sytui";',
          'import * as ui from "@synthryn/sytui/ui";',
          'import * as testing from "@synthryn/sytui/testing";',
          'import * as privateSurface from "@synthryn/sytui/_private/custom-surface";',
          "export { framework, ui, testing, privateSurface };",
          'export * from "@synthryn/sytui/_internal/semantic-projection";',
        ].join("\n"),
      ),
    ];
    // The package's script, run by node: `node_modules/.bin` holds no program Windows can start.
    const result = spawnSync(
      process.execPath,
      [
        join(root, "node_modules/oxlint/bin/oxlint"),
        "--config",
        join(root, ".oxlintrc.json"),
        "--format",
        "json",
        "--threads",
        "1",
        ...fixtureFiles,
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 1_048_576 },
    );

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);

    const report = JSON.parse(result.stdout) as {
      diagnostics: { filename: string; code: string; help: string }[];
    };
    expect(
      report.diagnostics
        .map(({ filename, code, help }) => {
          expect(code).toContain("no-restricted-imports");
          return [filename.slice(fixtureRoot.length + 1), help] as const;
        })
        .toSorted(([left], [right]) => left.localeCompare(right)),
      result.stdout,
    ).toEqual([
      ["apps/sypi/src/client-imports.ts", clientMessage],
      ["apps/sypi/src/client-imports.ts", clientMessage],
      ["packages/runtime/src/runtime-import.ts", runtimeMessage],
      ["packages/runtime/src/runtime-import.ts", runtimeMessage],
      ["packages/runtime/src/runtime-reexport.ts", runtimeMessage],
    ]);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
