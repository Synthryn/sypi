import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { it } from "vitest";

const moduleUrl = new URL("../../../packages/runtime/src/sqlite-warning.ts", import.meta.url).href;

// A child process gives each case Node's real default warning printer and real stderr.
function warningsPrinted(silence: boolean): string {
  const source = [
    `const { silenceSqliteExperimentalWarning } = await import(${JSON.stringify(moduleUrl)});`,
    silence ? "silenceSqliteExperimentalWarning();" : "",
    'const { DatabaseSync } = await import("node:sqlite");',
    'new DatabaseSync(":memory:").close();',
    'process.emitWarning("unrelated notice", "SyPiCheckWarning");',
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", source], {
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stderr;
}

it("the SQLite experimental notice is dropped while other warnings still print", () => {
  assert.match(warningsPrinted(false), /SQLite is an experimental feature/u);
  const silenced = warningsPrinted(true);
  assert.doesNotMatch(silenced, /SQLite is an experimental feature/u);
  assert.match(silenced, /SyPiCheckWarning: unrelated notice/u);
});
