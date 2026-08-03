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
});
