import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BUNDLED_STARTER_PROFILE_NAMES,
  BUNDLED_STARTER_PROFILES,
  DEFAULT_PROFILE,
  DEFAULT_STARTER_PROFILE,
  listStoredProfileNames,
  resolveActiveProfileName,
} from "../src/index.ts";

let root: string;
let previousAgentDir: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-public-profile-"));
  previousAgentDir = process.env["SYPI_CODING_AGENT_DIR"];
  process.env["SYPI_CODING_AGENT_DIR"] = join(root, "state");
});

afterEach(() => {
  if (previousAgentDir === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = previousAgentDir;
  rmSync(root, { recursive: true, force: true });
});

describe("public profile facade", () => {
  it("resolves trusted pins and lists stored profiles without host paths", () => {
    const state = join(root, "state");
    const cwd = join(root, "project");
    mkdirSync(join(state, "profiles"), { recursive: true });
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(join(state, "state.json"), JSON.stringify({ activeProfile: "personal" }));
    writeFileSync(join(state, "profiles", "personal.json"), "{}");
    writeFileSync(join(state, "profiles", "work.json"), "{}");
    writeFileSync(join(cwd, ".sypi", "profile"), "work\n");

    expect(DEFAULT_PROFILE).toBe("trusted");
    expect(DEFAULT_STARTER_PROFILE).toBe(DEFAULT_PROFILE);
    expect(BUNDLED_STARTER_PROFILE_NAMES).toEqual(["trusted", "focused", "cautious", "locked"]);
    expect(BUNDLED_STARTER_PROFILES.trusted.displayName).toBe("Personal");
    expect(BUNDLED_STARTER_PROFILES.locked.permissions).toBe("locked");
    expect(resolveActiveProfileName(cwd)).toBe("personal");
    expect(resolveActiveProfileName(cwd, true)).toBe("work");
    expect(listStoredProfileNames()).toEqual(["personal", "work"]);
  });
});
