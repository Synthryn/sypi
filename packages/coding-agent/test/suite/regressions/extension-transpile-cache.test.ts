import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import { loadExtensions } from "../../../src/core/extensions/loader.ts";

describe("extension transpile cache", () => {
  const roots: string[] = [];
  const savedAgentDir = process.env[ENV_AGENT_DIR];
  const savedTmpDir = process.env["TMPDIR"];

  function fixture(name: string) {
    const root = join(
      tmpdir(),
      `sypi-transpile-cache-${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    const tmp = join(root, "tmp");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(tmp, { recursive: true });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ sypi: { extensionApi: ">=0.5 <0.6", extensions: ["**/*.ts"] } }),
    );
    roots.push(root);
    return { root, cwd, agentDir, tmp };
  }

  afterEach(() => {
    if (savedAgentDir === undefined) {
      Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    } else {
      process.env[ENV_AGENT_DIR] = savedAgentDir;
    }
    if (savedTmpDir === undefined) {
      delete process.env["TMPDIR"];
    } else {
      process.env["TMPDIR"] = savedTmpDir;
    }
    while (roots.length > 0) {
      const root = roots.pop();
      if (root && existsSync(root)) {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("writes transpiled sources under the agent directory, not the OS temp directory", async () => {
    const { root, cwd, agentDir, tmp } = fixture("location");
    process.env[ENV_AGENT_DIR] = agentDir;
    process.env["TMPDIR"] = tmp;
    const extensionPath = join(root, "trivial.ts");
    writeFileSync(extensionPath, "export default function () {}\n", "utf-8");

    await loadExtensions([extensionPath], cwd);

    expect(existsSync(join(agentDir, "sypi", "cache", "transpile"))).toBe(true);
    expect(readdirSync(join(agentDir, "sypi", "cache", "transpile")).length).toBeGreaterThan(0);
    expect(existsSync(join(tmp, "jiti"))).toBe(false);
  });
});
