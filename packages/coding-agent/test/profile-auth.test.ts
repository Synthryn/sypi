import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  legacyAuthPaths,
  profileAuthPaths,
  profileCredentialNamespace,
} from "../src/core/profile-auth.ts";

let root: string;
let agentDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-profile-auth-"));
  agentDir = join(root, "state");
  mkdirSync(agentDir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("profileAuthPaths", () => {
  it("keeps distinct profiles in distinct paths and credential namespaces", () => {
    const work = profileAuthPaths(agentDir, "work");
    const personal = profileAuthPaths(agentDir, "personal");

    expect(work).toEqual({
      profileDir: join(agentDir, "profiles", "work"),
      authPath: join(agentDir, "profiles", "work", "auth.json"),
      modelsPath: join(agentDir, "profiles", "work", "models.json"),
      credentialNamespace: profileCredentialNamespace("work"),
    });
    expect(personal.authPath).not.toBe(work.authPath);
    expect(personal.modelsPath).not.toBe(work.modelsPath);
    expect(personal.credentialNamespace).not.toBe(work.credentialNamespace);
  });

  it("rejects profile names and agent roots that could escape the contract", () => {
    for (const name of ["../work", "work/child", "/work", ".", "", "work\\child"]) {
      expect(() => profileAuthPaths(agentDir, name)).toThrow("invalid profile name");
    }
    expect(() => profileAuthPaths("relative-state", "work")).toThrow(
      "requires an absolute agent directory",
    );
  });

  it("derives identifiers without reading or embedding credential contents", () => {
    const secret = "credential-value-must-not-appear";
    const legacy = legacyAuthPaths(agentDir);
    writeFileSync(legacy.authPath, JSON.stringify({ provider: { token: secret } }), "utf8");

    const paths = profileAuthPaths(agentDir, "work");
    const serialized = JSON.stringify(paths);

    expect(serialized).not.toContain(secret);
    expect(paths.credentialNamespace).toMatch(/^sypi\.profile\.[a-f0-9]{64}$/);
    expect(paths.credentialNamespace).not.toContain("work");
  });

  it("retains global locations as explicit migration-only legacy paths", () => {
    expect(legacyAuthPaths(agentDir)).toEqual({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
    });
  });
});
