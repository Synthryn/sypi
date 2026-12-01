import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Links } from "../src/links.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("saved links", () => {
  it("keeps a whole link and drops an entry whose fields are the wrong type", () => {
    const dir = mkdtempSync(join(tmpdir(), "links-"));
    dirs.push(dir);
    const good = {
      identifier: "ENG-1",
      title: "Fix",
      state: "Open",
      stateType: "started",
      url: "https://example.test/ENG-1",
      linkedAt: 5,
    };
    writeFileSync(
      join(dir, "links.json"),
      JSON.stringify({ good, bad: { ...good, linkedAt: "yesterday" }, worse: 7 }),
    );
    const links = new Links(dir);
    expect(links.get("good")).toEqual(good);
    expect(links.get("bad")).toBeUndefined();
    expect(links.get("worse")).toBeUndefined();
  });
});
