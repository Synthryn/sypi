import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverComposerShellCommands } from "../src/modes/interactive/composer-project-commands.ts";

describe("composer project commands", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it("prioritizes routine scripts and honors the declared package manager", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-composer-scripts-"));
    roots.push(root);
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        packageManager: "pnpm@10.0.0",
        scripts: { release: "release", dev: "dev", test: "test", check: "check" },
      }),
    );

    expect(discoverComposerShellCommands(root)).toEqual([
      { command: "pnpm run check", label: "check", description: "project script · pnpm run check" },
      { command: "pnpm run test", label: "test", description: "project script · pnpm run test" },
      { command: "pnpm run dev", label: "dev", description: "project script · pnpm run dev" },
      {
        command: "pnpm run release",
        label: "release",
        description: "project script · pnpm run release",
      },
    ]);
  });
});
