import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PermissionGuardStore } from "../src/core/permission-guard-store.ts";

describe("permission guard store", () => {
  it("reads only validated configs and fails safe on malformed state", () => {
    let raw = '{"disabled":["rm-root"]}';
    const store = new PermissionGuardStore({ directory: () => "/state", readText: () => raw });
    expect(store.load("personal")).toEqual({ disabled: ["rm-root"] });
    raw = "[]";
    expect(store.load("personal")).toEqual({});
    expect(() => store.path("../escape")).toThrow("invalid permission ruleset name");
  });

  it("keeps guard configuration beside the selected profile's rules", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-profile-guard-store-"));
    try {
      const store = new PermissionGuardStore({
        profile: { agentDir, profile: "work" },
      });
      const path = store.path("work-policy");
      expect(path).toBe(
        join(agentDir, "profiles", "work", "permissions", "work-policy.guard.json"),
      );
      mkdirSync(join(agentDir, "profiles", "work", "permissions"), { recursive: true });
      writeFileSync(path, JSON.stringify({ disabled: ["rm-root"] }));
      expect(store.load("work-policy")).toEqual({ disabled: ["rm-root"] });
      expect(
        () =>
          new PermissionGuardStore({
            directory: () => agentDir,
            profile: { agentDir, profile: "work" },
          }),
      ).toThrow("permission guard directory and profile cannot both be configured");
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});
