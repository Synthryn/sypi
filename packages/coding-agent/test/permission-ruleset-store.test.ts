import { describe, expect, it } from "vitest";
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
});
