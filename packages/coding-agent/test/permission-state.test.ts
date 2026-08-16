import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { isPermissionSecretFile, PermissionState } from "../src/core/permission-state.ts";
import type { EffectiveProfileOptions } from "../src/core/profile.ts";

describe("permission state", () => {
  it("preserves the root runtime contract through injected package boundaries", () => {
    let profileOptions: EffectiveProfileOptions | undefined;
    let raw = "";
    let revision = 1;
    const writes: Array<{ readonly path: string; readonly text: string }> = [];
    const state = new PermissionState({
      agentDir: () => "/state",
      directory: () => "/state/permissions",
      resolveProfile: (options) => {
        profileOptions = options;
        return { name: "work", body: { permissions: "strict" } };
      },
      rulesets: {
        appendText: (path, text) => {
          raw += text;
          revision += 1;
          writes.push({ path, text });
        },
        ctimeMs: () => revision,
        listEntries: () => ["work.jsonl", "bad name.jsonl", "notes.txt", "alpha.jsonl"],
        mtimeMs: () => revision,
        readText: () => raw,
        writeText: (path, text) => {
          raw = text;
          revision += 1;
          writes.push({ path, text });
        },
      },
    });

    expect(state.activeRuleset("/project", true)).toBe("strict");
    expect(profileOptions).toEqual({ agentDir: "/state", cwd: "/project", projectTrusted: true });
    expect(state.directory()).toBe("/state/permissions");
    expect(state.path("strict")).toBe("/state/permissions/strict.jsonl");
    expect(state.list()).toEqual(["alpha", "work"]);

    state.write("strict", [{ action: "allow", tool: "read" }]);
    expect(state.load("strict")).toEqual([{ action: "allow", tool: "read" }]);
    state.append("strict", { action: "deny", path: "**/.env" });
    expect(state.load("strict")).toEqual([
      { action: "allow", tool: "read" },
      { action: "deny", path: "**/.env" },
    ]);
    expect(writes).toEqual([
      {
        path: "/state/permissions/strict.jsonl",
        text: '{"action":"allow","tool":"read"}\n',
      },
      {
        path: "/state/permissions/strict.jsonl",
        text: '{"action":"deny","path":"**/.env"}\n',
      },
    ]);
  });

  it("falls back safely and keeps secret classification in the package owner", () => {
    const state = new PermissionState({
      agentDir: () => "/state",
      directory: () => "/state/permissions",
      resolveProfile: () => ({ name: "personal", body: { permissions: "../escape" } }),
    });

    expect(state.activeRuleset("/project", false)).toBe("trusted");
    expect(() => state.path("../escape")).toThrow("invalid permission ruleset name");
    expect(isPermissionSecretFile("/project/.env.local")).toBe(true);
    // A remote url in .git/config routinely carries a token.
    expect(isPermissionSecretFile("/project/.git/config")).toBe(true);
    expect(isPermissionSecretFile("/project/src/index.ts")).toBe(false);
    expect(isPermissionSecretFile("/project/config")).toBe(false);
    expect(
      existsSync(new URL("../../../extensions/sypi-permissions/state.ts", import.meta.url)),
    ).toBe(false);
  });

  it("stores rulesets below the validated profile namespace when selected", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-permission-state-"));
    const state = new PermissionState({
      agentDir: () => agentDir,
      profile: "work",
    });

    try {
      expect(state.directory()).toBe(join(agentDir, "profiles", "work", "permissions"));
      expect(state.path("strict")).toBe(
        join(agentDir, "profiles", "work", "permissions", "strict.jsonl"),
      );
      expect(() =>
        new PermissionState({
          agentDir: () => agentDir,
          profile: "../escape",
        }).directory(),
      ).toThrow("invalid profile name");
      expect(
        () => new PermissionState({ directory: () => "/state/permissions", profile: "work" }),
      ).toThrow("cannot both be configured");
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});
