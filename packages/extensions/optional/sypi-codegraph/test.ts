import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import codegraph, { buildIndex, clearIndexCache, getIndex, searchSymbols } from "./index.js";

const USER_SOURCE = `export function createUser(name: string) {
  return validate(name);
}
export function validate(name: string) {
  return name.length > 0;
}
`;

const APP_SOURCE = `import { createUser } from "./user";
export class App {
  start() {
    createUser("alice");
  }
}
`;

const directories: string[] = [];
const originalState = process.env["SYPI_CODING_AGENT_DIR"];

afterEach(() => {
  clearIndexCache();
  if (originalState === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = originalState;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

describe("sypi-codegraph", () => {
  it("indexes definitions and fuzzy symbol queries", () => {
    const index = buildIndex(
      new Map([
        ["src/user.ts", USER_SOURCE],
        ["src/app.ts", APP_SOURCE],
      ]),
      1000,
    );

    expect(index.defs.map((definition) => definition.name)).toContain("createUser");
    expect(searchSymbols(index, "creatusr", 5)[0]?.name).toBe("createUser");
  });

  it("uses public project state and shared harness for tool queries", async () => {
    const project = temporaryDirectory("sypi-codegraph-project-");
    mkdirSync(join(project, "src"));
    writeFileSync(join(project, "src", "user.ts"), USER_SOURCE);
    writeFileSync(join(project, "src", "app.ts"), APP_SOURCE);
    mkdirSync(join(project, "node_modules"));
    writeFileSync(join(project, "node_modules", "ignored.ts"), "export function ignored() {}\n");

    const harness = createHarness({ cwd: project });
    await harness.load(codegraph);
    const callers = await harness.callTool("codegraph", { op: "callers", symbol: "validate" });
    const map = await harness.callTool("codegraph", { op: "repo-map", budget: 1000 });

    expect(callers.content[0]?.text).toContain("createUser");
    expect(map.content[0]?.text).toContain("src/user.ts");
    const index = getIndex(project, 1000, true);
    const snapshot = join(
      harness.home,
      "codegraph",
      readdirSync(join(harness.home, "codegraph"))[0] ?? "",
      "index.json",
    );
    expect(readFileSync(snapshot, "utf8")).toContain("createUser");
    expect(index.files).not.toContain("node_modules/ignored.ts");
    harness.cleanup();
  });

  it("builds only after enabled session start", async () => {
    const project = temporaryDirectory("sypi-codegraph-project-");
    mkdirSync(join(project, "src"));
    writeFileSync(join(project, "src", "user.ts"), USER_SOURCE);

    const harness = createHarness({ cwd: project });
    harness.scopedSettings.set("codegraph", { autoIndex: true });
    await harness.load(codegraph);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(getIndex(project, 1000, false).defs).not.toHaveLength(0);
    harness.cleanup();
  });
});
