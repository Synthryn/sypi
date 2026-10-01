import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

it("headless runtime imports retain protocol ownership", () => {
  const root = resolve(process.cwd());
  const fixtureRoot = mkdtempSync(join(tmpdir(), "sypi-import-boundary-"));
  try {
    const fixtureFiles = [
      writeFixture(
        fixtureRoot,
        "packages/protocol/src/session-contract.ts",
        "export const protocol = true;\n",
      ),
      writeFixture(
        fixtureRoot,
        "apps/tui/src/client-view.tsx",
        "export const ClientView = null;\n",
      ),
      writeFixture(
        fixtureRoot,
        "packages/runtime/src/runtime-import.ts",
        [
          'import * as protocol from "../../protocol/src/session-contract.ts";',
          'import * as clientView from "../../../apps/tui/src/client-view.tsx";',
          'import * as ui from "sytui/ui";',
          "export { protocol, clientView, ui };",
        ].join("\n"),
      ),
      writeFixture(
        fixtureRoot,
        "packages/runtime/src/runtime-reexport.ts",
        'export * from "../../../apps/tui/src/client-view.tsx";\n',
      ),
      writeFixture(
        fixtureRoot,
        "apps/tui/src/client-imports.ts",
        [
          'import * as framework from "sytui";',
          'import * as ui from "sytui/ui";',
          'import * as testing from "@sytui/testing";',
          'import * as privateSurface from "@sytui/core/_private/custom-surface";',
          "export { framework, ui, testing, privateSurface };",
          'export * from "@sytui/jsx/_internal/semantic-projection";',
        ].join("\n"),
      ),
      join(root, "packages/runtime/src/sessions/client-turn-peer.ts"),
      join(root, "packages/protocol/src/session-contract.ts"),
      join(root, "apps/tui/src/app/client-app.tsx"),
      join(root, "apps/tui/src/profiles/editor.tsx"),
      join(root, "apps/tui/src/shell/shell.tsx"),
      join(root, "apps/tui/src/profiles/editor.native-test.ts"),
      join(root, "apps/tui/src/shell/shell.native-test.ts"),
    ];
    const result = spawnSync(
      join(root, "node_modules/.bin/oxlint"),
      [
        "--config",
        join(root, ".oxlintrc.json"),
        "--format",
        "json",
        "--threads",
        "1",
        ...fixtureFiles,
      ],
      {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 1_048_576,
        timeout: 10_000,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);

    const report = JSON.parse(result.stdout) as { diagnostics: unknown[] };
    expect(report.diagnostics).toHaveLength(5);
    const diagnostics = JSON.stringify(report.diagnostics);
    expect(diagnostics).toContain("no-restricted-imports");
    expect(diagnostics.split(runtimeMessage)).toHaveLength(4);
    expect(diagnostics.split(clientMessage)).toHaveLength(3);
    expect(diagnostics).toContain("runtime-import.ts");
    expect(diagnostics).toContain("runtime-reexport.ts");
    expect(diagnostics).toContain("client-imports.ts");
    expect(diagnostics).not.toContain("client-app.tsx");
    expect(diagnostics).not.toContain("client-turn-peer.ts");
    expect(diagnostics).not.toContain("session-contract.ts");
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
