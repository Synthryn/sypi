import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cloneProfile } from "../src/core/profile-clone.ts";
import { readProfileDocument, writeProfileDocument } from "../src/core/profile.ts";

let agentDir: string;

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "sypi-profile-clone-"));
  mkdirSync(join(agentDir, "profiles"));
});

afterEach(() => rmSync(agentDir, { recursive: true, force: true }));

describe("cloneProfile", () => {
  it("preserves known and unknown configuration while omitting secrets and live state", () => {
    writeProfileDocument(agentDir, "work", {
      description: "work profile",
      model: "provider/model",
      futureSetting: { enabled: true, nested: ["value"] },
      apiToken: "secret",
      nested: { clientSecret: "secret", keep: "yes", runtimeState: { pid: 42 } },
      session: { id: "session-1" },
    });

    const result = cloneProfile(agentDir, "work", "personal");

    expect(readProfileDocument(agentDir, "personal")).toEqual({
      description: "work profile",
      model: "provider/model",
      futureSetting: { enabled: true, nested: ["value"] },
      nested: { keep: "yes" },
    });
    expect(result.source).toEqual({
      name: "work",
      path: join(agentDir, "profiles", "work.json"),
    });
    expect(result.target).toEqual({
      name: "personal",
      path: join(agentDir, "profiles", "personal.json"),
    });
    expect(result.copiedKeys).toEqual(["description", "futureSetting", "model", "nested"]);
    expect(result.omittedKeys).toEqual([
      "apiToken",
      "nested.clientSecret",
      "nested.runtimeState",
      "session",
    ]);
  });

  it("rejects invalid names, missing sources, and collisions before writing", () => {
    writeProfileDocument(agentDir, "work", { model: "provider/model" });

    expect(() => cloneProfile(agentDir, "missing", "personal")).toThrow(/missing or invalid/);
    expect(() => cloneProfile(agentDir, "work", "bad name")).toThrow(/invalid target/);
    expect(() => cloneProfile(agentDir, "work", "work")).toThrow(/already exists/);
    expect(readdirSync(join(agentDir, "profiles"))).toEqual(["work.json"]);
  });

  it("treats malformed sources and malformed targets as occupied without writing", () => {
    writeFileSync(join(agentDir, "profiles", "work.json"), "not json");
    expect(() => cloneProfile(agentDir, "work", "personal")).toThrow(/missing or invalid/);

    writeProfileDocument(agentDir, "source", { theme: "maple" });
    writeFileSync(join(agentDir, "profiles", "personal.json"), "not json");
    expect(() => cloneProfile(agentDir, "source", "personal")).toThrow(/already exists/);
    expect(readFileSync(join(agentDir, "profiles", "personal.json"), "utf8")).toBe("not json");
  });

  it("is deterministic for repeated clones to distinct names", () => {
    writeProfileDocument(agentDir, "source", { zeta: 1, alpha: { keep: true } });

    const first = cloneProfile(agentDir, "source", "copy-a");
    const second = cloneProfile(agentDir, "source", "copy-b");

    expect(first.copiedKeys).toEqual(second.copiedKeys);
    expect(first.omittedKeys).toEqual(second.omittedKeys);
    expect(readProfileDocument(agentDir, "copy-a")).toEqual(
      readProfileDocument(agentDir, "copy-b"),
    );
    expect(() => cloneProfile(agentDir, "source", "copy-a")).toThrow(/already exists/);
    expect(readProfileDocument(agentDir, "copy-a")).toEqual({
      zeta: 1,
      alpha: { keep: true },
    });
  });
});
