import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { entryFiles, sourceUse, undeclared } from "./machine-use.ts";

const plugins = import.meta.dirname;
const bundled = readdirSync(plugins).filter((id) => existsSync(join(plugins, id, "src")));
const scratch = mkdtempSync(join(tmpdir(), "sypi-machine-use-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("bundled plugins declare their direct machine use", () => {
  it.each(bundled)(
    "%s",
    async (id) => {
      const root = join(plugins, id);
      const manifest = JSON.parse(readFileSync(join(root, "sypi-plugin.json"), "utf8")) as {
        readonly machineUse?: Partial<Record<string, readonly string[]>>;
      };
      expect(undeclared(await sourceUse(entryFiles(root)), manifest.machineUse ?? {})).toEqual([]);
    },
    30_000,
  );
});

describe("the source scan", () => {
  it("follows re-exports, dynamic imports and indirect environment reads", async () => {
    const root = join(scratch, "indirect");
    mkdirSync(root);
    writeFileSync(join(root, "main.ts"), `export * from "./a.ts";\nawait import("./b.ts");\n`);
    writeFileSync(join(root, "a.ts"), `export { spawn } from "node:child_process";\n`);
    writeFileSync(
      join(root, "b.ts"),
      `const { env } = process;\nconsole.log(env, process.env["TOKEN"], process.env.SYPI_OWN);\n` +
        `await globalThis.fetch("https://x.test");\nawait import("node:sqlite");\n`,
    );
    expect(undeclared(await sourceUse([join(root, "main.ts")]), {})).toEqual([
      expect.stringContaining("node:child_process"),
      expect.stringContaining("fetch"),
      expect.stringContaining("node:sqlite"),
      expect.stringContaining("TOKEN"),
      expect.stringContaining("whole environment"),
    ]);
  });

  it("sees sockets that use neither fetch nor node:http", async () => {
    const root = join(scratch, "sockets");
    mkdirSync(root);
    writeFileSync(join(root, "tls.ts"), `import { connect } from "node:tls";\nconnect(443);\n`);
    writeFileSync(join(root, "ws.ts"), `new WebSocket("wss://x.test");\n`);
    writeFileSync(join(root, "global.ts"), `new globalThis.WebSocket("wss://x.test");\n`);
    for (const file of ["tls.ts", "ws.ts", "global.ts"])
      expect(undeclared(await sourceUse([join(root, file)]), {})).toHaveLength(1);
  });

  it("ignores text, local names called fetch and SyPi's own variables", async () => {
    const root = join(scratch, "quiet");
    mkdirSync(root);
    writeFileSync(
      join(root, "main.ts"),
      `export const note = 'import "node:http"; fetch(); process.env.HOME';\n` +
        `export function run(fetch: () => void) {\n  fetch();\n  return process.env.SYPI_OWN;\n}\n`,
    );
    expect(undeclared(await sourceUse([join(root, "main.ts")]), {})).toEqual([]);
  });
});
