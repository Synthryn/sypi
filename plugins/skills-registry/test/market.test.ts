import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cloneUrl,
  downloadPath,
  installs,
  parseListings,
  parsePackage,
  searchPath,
} from "../src/market.ts";

/** Responses recorded from the live index (skills.sh) on 2026-11-29, trimmed to a few entries. */
export const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

describe("the public skills index format", () => {
  it("reads a search response", () => {
    const found = parseListings(fixture("search-react.json"));
    expect(found).toHaveLength(6);
    expect(found[0]).toEqual({
      source: "vercel-labs/agent-skills",
      skillId: "vercel-react-best-practices",
      name: "vercel-react-best-practices",
      installs: 944037,
      official: false,
    });
  });

  it("reads the all-time list with official marks", () => {
    const [first] = parseListings(fixture("all-time.json"));
    expect(first).toMatchObject({ source: "vercel-labs/skills", skillId: "find-skills" });
    expect(first?.official).toBe(true);
  });

  it("reads the trending list", () => {
    expect(parseListings(fixture("trending.json"))[0]).toMatchObject({
      skillId: "ui-design",
      installs: 33406,
    });
  });

  it("skips entries it cannot trust and strips control characters", () => {
    const body = JSON.stringify({
      skills: [
        { source: "a/b", skillId: "ok", name: "o\u001b[31mk\u0007", installs: 3 },
        { source: "a/b", skillId: "../escape", name: "bad", installs: 1 },
        { source: "", skillId: "no-source", name: "x", installs: 1 },
        { source: "a/b", skillId: "negative", name: "n", installs: -4 },
        "not an object",
      ],
    });
    const found = parseListings(body);
    expect(found.map((entry) => entry.skillId)).toEqual(["ok", "negative"]);
    expect(found[0]?.name).toBe("o [31mk");
    expect(found[1]?.installs).toBe(0);
  });

  it("explains an error body and a body that is not JSON", () => {
    expect(() => parseListings('{"error":"Query must be at least 2 characters"}')).toThrow(
      "at least 2 characters",
    );
    expect(() => parseListings("<html>")).toThrow("not JSON");
    expect(() => parseListings("{}")).toThrow("unknown format");
  });

  it("reads a downloaded package for its SKILL.md", () => {
    const found = parsePackage(fixture("download-find-skills.json"));
    expect(found?.files).toBe(1);
    expect(found?.skill).toContain("name: find-skills");
    expect(parsePackage('{"files":[{"path":"a.md","contents":"x"}]}')).toBeUndefined();
    expect(parsePackage("nope")).toBeUndefined();
  });

  it("builds the request paths the CLI uses", () => {
    expect(searchPath(" react hooks ")).toBe("search?q=react+hooks");
    expect(downloadPath("vercel-labs/skills", "find-skills")).toBe(
      "download/vercel-labs/skills/find-skills",
    );
  });

  it("clones only GitHub style owner/repo sources", () => {
    expect(cloneUrl("https://github.com/", "vercel-labs/skills")).toBe(
      "https://github.com/vercel-labs/skills.git",
    );
    expect(cloneUrl("https://github.com/", "open.feishu.cn")).toBeUndefined();
    expect(cloneUrl("https://github.com/", "../x/y")).toBeUndefined();
    expect(cloneUrl("https://github.com/", "a/b/../c")).toBeUndefined();
  });

  it("formats install counts like the CLI", () => {
    expect(installs(1)).toBe("1 install");
    expect(installs(944037)).toBe("944K installs");
    expect(installs(1_711_041)).toBe("1.7M installs");
  });
});
