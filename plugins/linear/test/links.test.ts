import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const entry = {
  identifier: "ENG-2",
  title: "Next",
  state: "Open",
  stateType: "started",
  url: "https://example.test/ENG-2",
  linkedAt: 9,
};

it("keeps a file it cannot parse aside before saving over it", () => {
  const dir = mkdtempSync(join(tmpdir(), "links-"));
  dirs.push(dir);
  writeFileSync(join(dir, "links.json"), '{"a":{"identifier":"ENG-1"');
  new Links(dir).set("b", entry);
  const aside = readdirSync(dir).find((name) => name.includes("corrupt"));
  expect(aside && readFileSync(join(dir, aside), "utf8")).toBe('{"a":{"identifier":"ENG-1"');
  expect(new Links(dir).get("b")).toEqual(entry);
});

it("does not treat a file it cannot read as empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "links-"));
  dirs.push(dir);
  mkdirSync(join(dir, "links.json"));
  expect(() => new Links(dir).get("a")).toThrow(/EISDIR/u);
});
