import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PermissionRulesetError,
  PermissionRulesetStore,
} from "../src/core/permission-ruleset-store.ts";

describe("permission ruleset store", () => {
  it("validates names, fails closed, and invalidates mtime cache", () => {
    let raw = '{"action":"allow","tool":"bash"}\n';
    let mtime = 1;
    const store = new PermissionRulesetStore({
      directory: () => "/state/permissions",
      readText: () => raw,
      mtimeMs: () => mtime,
    });
    expect(store.load("personal")).toEqual([{ action: "allow", tool: "bash" }]);
    raw = '{"action":"deny","tool":"bash"}\n';
    expect(store.load("personal")).toEqual([{ action: "allow", tool: "bash" }]);
    mtime = 2;
    expect(store.load("personal")).toEqual([{ action: "deny", tool: "bash" }]);
    expect(() => store.load("../escape")).toThrow("invalid permission ruleset name");
    raw = "not json\n";
    mtime = 3;
    expect(() => store.load("personal")).toThrow(PermissionRulesetError);
  });

  it("lists names, treats a missing directory as empty, and fails closed when unreadable", () => {
    const store = new PermissionRulesetStore({
      directory: () => "/state/permissions",
      listEntries: () => ["b.jsonl", "a.jsonl", "notes.txt", "..bad.jsonl"],
    });
    expect(store.list()).toEqual(["a", "b"]);

    const missing = new PermissionRulesetStore({
      directory: () => "/state/permissions",
      listEntries: () => {
        throw Object.assign(new Error("no such directory"), { code: "ENOENT" });
      },
    });
    expect(missing.list()).toEqual([]);

    const unreadable = new PermissionRulesetStore({
      directory: () => "/state/permissions",
      listEntries: () => {
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      },
    });
    expect(() => unreadable.list()).toThrow(PermissionRulesetError);
  });

  it("rejects malformed writes before they reach persistent state", () => {
    const writes: string[] = [];
    const store = new PermissionRulesetStore({
      directory: () => "/state/permissions",
      writeText: (_path, text) => writes.push(text),
    });
    const malformed = { action: "allow", tool: "bash", unexpected: true } as const;

    expect(() => store.write("personal", [malformed])).toThrow(PermissionRulesetError);
    expect(writes).toEqual([]);
  });

  describe("same-granule rewrite", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("does not serve a same-granule rewrite from the stale cache", () => {
      // A freshly-written file: its mtime is "now", so a read this instant
      // lands in the same coarse timestamp granule as the write.
      const mtime = Date.now();
      let raw = '{"action":"allow","tool":"bash"}\n';
      const store = new PermissionRulesetStore({
        directory: () => "/state/permissions",
        readText: () => raw,
        mtimeMs: () => mtime,
      });

      expect(store.load("personal")).toEqual([{ action: "allow", tool: "bash" }]);

      // A second write lands within the same granule, so its mtime ties the
      // cached entry's — a naive mtime-only cache would keep serving "allow".
      raw = '{"action":"deny","tool":"bash"}\n';
      expect(store.load("personal")).toEqual([{ action: "deny", tool: "bash" }]);
    });

    it("trusts the cache once a read has genuinely outrun the granule", () => {
      const mtime = Date.now();
      let raw = '{"action":"allow","tool":"bash"}\n';
      const store = new PermissionRulesetStore({
        directory: () => "/state/permissions",
        readText: () => raw,
        mtimeMs: () => mtime,
      });

      // Advance well past the granule before the first read, so this entry is
      // marked settled and later same-mtime reads may trust it.
      vi.advanceTimersByTime(3_000);
      expect(store.load("personal")).toEqual([{ action: "allow", tool: "bash" }]);

      raw = '{"action":"deny","tool":"bash"}\n';
      expect(store.load("personal")).toEqual([{ action: "allow", tool: "bash" }]);
    });
  });
});
