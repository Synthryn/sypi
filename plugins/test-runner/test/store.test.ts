import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/state.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("saved runs", () => {
  it("keeps whole history lines and ignores malformed ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "runs-"));
    dirs.push(dir);
    const line = {
      at: 1,
      trigger: "tool",
      scope: "all tests",
      ok: true,
      summary: "node: 2 passed",
    };
    writeFileSync(
      join(dir, "runs.json"),
      JSON.stringify({
        version: 1,
        earlier: [line, { ...line, at: "later" }, { ...line, trigger: "cron" }, null, 4],
      }),
    );
    expect(new Store(dir).history()).toEqual([line]);
  });
});
