import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfileContext, profileStateRoot } from "../src/core/profile-context.ts";

let root: string;
let agentDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-profile-context-"));
  agentDir = join(root, "state");
  cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeProfile(name: string, body: Readonly<Record<string, unknown>>): void {
  writeFileSync(join(agentDir, "profiles", `${name}.json`), JSON.stringify(body));
}

function setActive(name: string): void {
  writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: name }));
}

function context(projectTrusted = false, runtimeGeneration = 1) {
  return createProfileContext({ cwd, agentDir, projectTrusted, runtimeGeneration });
}

describe("ProfileContext", () => {
  it("isolates profile state and credential namespaces without creating directories", () => {
    writeProfile("work", { mode: "safe" });
    writeProfile("personal", { mode: "flexible" });
    setActive("work");
    const work = context(false, 4);
    setActive("personal");
    const personal = context(false, 5);

    expect(work).toMatchObject({
      profileName: "work",
      profileId: "work",
      runtimeGeneration: 4,
      stateRoot: join(agentDir, "profiles", "work"),
      credentialNamespace: "profile:work",
      namespaces: {
        permissions: join(agentDir, "profiles", "work", "permissions"),
        sessions: join(agentDir, "profiles", "work", "sessions"),
        memory: join(agentDir, "profiles", "work", "memory"),
        scratch: join(agentDir, "profiles", "work", "scratch"),
        cache: join(agentDir, "profiles", "work", "cache"),
      },
    });
    expect(personal.stateRoot).not.toBe(work.stateRoot);
    expect(personal.credentialNamespace).not.toBe(work.credentialNamespace);
    expect(existsSync(work.stateRoot)).toBe(false);
    expect(existsSync(personal.stateRoot)).toBe(false);
  });

  it("uses a deterministic revision that changes with effective profile data", () => {
    writeProfile("trusted", { z: true, nested: { b: 2, a: 1 } });
    const first = context();
    writeProfile("trusted", { nested: { a: 1, b: 2 }, z: true });
    const reordered = context();
    writeProfile("trusted", { nested: { a: 3, b: 2 }, z: true });
    const changed = context();

    expect(first.revision).toMatch(/^[a-f0-9]{64}$/u);
    expect(reordered.revision).toBe(first.revision);
    expect(changed.revision).not.toBe(first.revision);
  });

  it("preserves trusted project profile selection and overrides", () => {
    writeProfile("personal", { theme: { name: "day" }, model: "global" });
    writeProfile("work", { theme: { name: "work", contrast: "low" }, model: "pinned" });
    setActive("personal");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(join(cwd, ".sypi", "profile"), "work\n");
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ theme: { contrast: "high" }, model: "project" }),
    );

    const untrusted = context(false);
    const trusted = context(true);

    expect(untrusted.profileName).toBe("personal");
    expect(untrusted.effectiveProfile).toEqual({ theme: { name: "day" }, model: "global" });
    expect(trusted.profileName).toBe("work");
    expect(trusted.effectiveProfile).toEqual({
      theme: { name: "work", contrast: "high" },
      model: "project",
    });
    expect(trusted.revision).not.toBe(untrusted.revision);
  });

  it("rejects unsafe names and keeps resolver fallbacks inside the profile root", () => {
    for (const name of ["../escape", "a/b", "a\\b", ".", "..", "/absolute"]) {
      expect(() => profileStateRoot(agentDir, name)).toThrow("invalid profile name");
    }
    writeProfile("trusted", { mode: "fallback" });
    setActive("../../escape");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(join(cwd, ".sypi", "profile"), "../escape\n");

    const resolved = context(true);
    const profilesRoot = join(agentDir, "profiles");
    const stateRelative = relative(profilesRoot, resolved.stateRoot);
    expect(resolved.profileName).toBe("trusted");
    expect(stateRelative).not.toBe("..");
    expect(stateRelative.startsWith(`..${sep}`)).toBe(false);
    expect(isAbsolute(stateRelative)).toBe(false);
    expect(existsSync(resolved.stateRoot)).toBe(false);
    expect(() => context(false, -1)).toThrow("non-negative safe integer");
  });

  it("deeply freezes a snapshot independently of later profile reads", () => {
    writeProfile("trusted", { mode: "original", nested: { value: 1 }, list: [{ id: 1 }] });
    const snapshot = context();
    const nested = snapshot.effectiveProfile["nested"];
    const list = snapshot.effectiveProfile["list"];
    if (typeof nested !== "object" || nested === null || !Array.isArray(list)) {
      throw new Error("expected nested profile fixtures");
    }

    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.namespaces)).toBe(true);
    expect(Object.isFrozen(snapshot.effectiveProfile)).toBe(true);
    expect(Object.isFrozen(nested)).toBe(true);
    expect(Object.isFrozen(list)).toBe(true);
    expect(Object.isFrozen(list[0])).toBe(true);
    expect(Reflect.set(snapshot, "profileName", "personal")).toBe(false);
    expect(Reflect.set(nested, "value", 2)).toBe(false);

    writeProfile("trusted", { mode: "changed", nested: { value: 2 }, list: [] });
    expect(snapshot.effectiveProfile["mode"]).toBe("original");
    expect(context().effectiveProfile["mode"]).toBe("changed");
  });
});
