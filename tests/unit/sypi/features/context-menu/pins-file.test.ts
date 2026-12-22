import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createPins } from "../../../../../apps/sypi/src/features/context-menu/pins.ts";
import { fileStorage } from "../../../../../apps/sypi/src/features/ledger/file-storage.ts";

const home = mkdtempSync(join(tmpdir(), "sypi-pins-"));
afterEach(() => {
  for (const name of readdirSync(home)) rmSync(join(home, name));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("a damaged pins file", () => {
  it.each(["{ not json", "[]"])("keeps %s aside when the next pin is written", (broken) => {
    const path = join(home, "pins.json");
    writeFileSync(path, broken);
    createPins(fileStorage(path)).toggle("s", { id: "1", role: "user", text: "new" });
    const aside = readdirSync(home).find((name) => name.startsWith("pins.json.bad-"));
    expect(readFileSync(join(home, aside ?? ""), "utf8")).toBe(broken);
    expect(readFileSync(path, "utf8")).toContain("new");
  });
});
