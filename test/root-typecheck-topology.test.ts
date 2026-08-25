import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const TSC = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));

/** tsc reports forward slashes on every platform; resolve puts both sides in the host's form. */
function rootTypecheckFiles(): readonly string[] {
  return execFileSync(process.execPath, [TSC, "--noEmit", "--listFilesOnly"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => path !== "")
    .map((path) => resolve(path.trim()));
}

describe("root typecheck topology", () => {
  it("consumes coding-agent built declarations without loading its runtime graph", () => {
    const files = rootTypecheckFiles();
    const agent = (...segments: readonly string[]): string =>
      join(ROOT, "packages", "coding-agent", ...segments);

    expect(files).toContain(agent("dist", "extension-api.d.ts"));
    expect(files).toContain(agent("dist", "core", "context-runtime-snapshot.d.ts"));
    expect(files).not.toContain(agent("src", "index.ts"));
    expect(files).not.toContain(agent("src", "main.ts"));
    expect(files).not.toContain(agent("src", "core", "agent-session.ts"));
    expect(files).not.toContain(agent("src", "core", "extensions", "loader.ts"));
  });
});
