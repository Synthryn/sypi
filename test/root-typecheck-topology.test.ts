import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const TSC = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));

function rootTypecheckFiles(): readonly string[] {
  return execFileSync(process.execPath, [TSC, "--noEmit", "--listFilesOnly"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => path !== "");
}

describe("root typecheck topology", () => {
  it("consumes coding-agent built declarations without loading its runtime graph", () => {
    const files = rootTypecheckFiles();

    expect(files).toContain(`${ROOT}/packages/coding-agent/dist/extension-api.d.ts`);
    expect(files).toContain(
      `${ROOT}/packages/coding-agent/dist/core/context-runtime-snapshot.d.ts`,
    );
    expect(files).not.toContain(`${ROOT}/packages/coding-agent/src/index.ts`);
    expect(files).not.toContain(`${ROOT}/packages/coding-agent/src/main.ts`);
    expect(files).not.toContain(`${ROOT}/packages/coding-agent/src/core/agent-session.ts`);
    expect(files).not.toContain(`${ROOT}/packages/coding-agent/src/core/extensions/loader.ts`);
  });
});
