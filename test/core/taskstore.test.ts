import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveTaskTarget } from "../../core/taskstore.ts";
import { createHarness } from "../harness.ts";

function writeOrdnaConfig(cwd: string, value: string): void {
  mkdirSync(join(cwd, ".ordna"));
  writeFileSync(join(cwd, ".ordna", "config.yaml"), `tasksDir: ${value}\n`);
}

describe("core taskstore config", () => {
  it.each(["null", "~", "true", "false", "0", "-1", "2.5"])(
    "rejects non-string tasksDir scalar %s",
    (value) => {
      const h = createHarness();
      writeOrdnaConfig(h.cwd, value);

      expect(() => resolveTaskTarget(h.cwd)).toThrow(/tasksDir must be a nonempty relative path/);
    },
  );

  it("keeps quoted scalar spellings as directory names", () => {
    const h = createHarness();
    writeOrdnaConfig(h.cwd, '"null"');

    expect(resolveTaskTarget(h.cwd).dir).toBe(join(h.cwd, "null"));
  });
});
