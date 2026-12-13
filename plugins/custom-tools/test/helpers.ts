import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const put = (base: string, file: string, body: unknown) =>
  writeFileSync(
    join(base, ".sypi", "tools", file),
    typeof body === "string" ? body : JSON.stringify(body),
  );

/** A workspace and a home directory, each with an empty `.sypi/tools`. */
export function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "custom-tools-"));
  const workspace = join(root, "ws");
  const home = join(root, "home");
  for (const base of [workspace, home])
    mkdirSync(join(base, ".sypi", "tools"), { recursive: true });
  return {
    workspace,
    home,
    putWorkspace: (f: string, b: unknown) => put(workspace, f, b),
    putHome: (f: string, b: unknown) => put(home, f, b),
  };
}

export const lint = {
  name: "lint",
  description: "Lint a path",
  command: "scripts/lint.sh",
  args: ["--fix", "{path}", "--count={n}"],
  inputSchema: { path: { type: "string", maxLength: 32 }, n: { type: "integer" } },
  required: ["path"],
};
