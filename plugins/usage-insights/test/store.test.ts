import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { emptyBucket, Store } from "../src/store.ts";

it("sets aside a file that is not a usage ledger instead of overwriting it, and keeps a valid one", () => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-insights-"));
  try {
    const file = join(directory, "insights.json");
    const valid = {
      v: 1,
      days: { "2026-11-30": { app: emptyBucket() } },
      sessions: {},
      seen: ["e1"],
    };
    writeFileSync(file, JSON.stringify(valid));
    expect(new Store(directory).fresh("e1")).toBe(false);

    const damaged = JSON.stringify({
      ...valid,
      days: { d: { app: { ...emptyBucket(), hours: [] } } },
    });
    writeFileSync(file, damaged);
    const store = new Store(directory);
    expect(store.fresh("e1")).toBe(true);
    store.update(30, () => true);
    expect(
      readFileSync(
        join(
          directory,
          readdirSync(directory).find((name) => name.startsWith("insights.json.bad-")) ?? "",
        ),
        "utf8",
      ),
    ).toBe(damaged);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
