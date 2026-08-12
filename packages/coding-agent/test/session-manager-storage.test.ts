import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getDefaultSessionDirPath,
  getProfileSessionDir,
  getProfileSessionDirPath,
  isProfileSessionDirPath,
} from "../src/core/session-manager-storage.ts";

describe("session manager storage paths", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const directory of tempDirs.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("isolates profile-scoped session directories", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-session-storage-"));
    tempDirs.push(agentDir);

    const work = getProfileSessionDirPath("/workspace/project", "work", agentDir);
    const personal = getProfileSessionDirPath("/workspace/project", "personal", agentDir);

    expect(work).toBe(join(agentDir, "profiles", "work", "sessions", "--workspace-project--"));
    expect(personal).not.toBe(work);
    expect(existsSync(join(agentDir, "profiles"))).toBe(false);
  });

  it.each(["", ".", "../escape", "profile/name", "with space", "a".repeat(49)])(
    "rejects invalid profile name %j",
    (profile) => {
      expect(() => getProfileSessionDirPath("/workspace/project", profile, "/tmp/agent")).toThrow(
        "invalid profile name",
      );
    },
  );

  it("keeps cwd encoding stable", () => {
    const first = getProfileSessionDirPath("/Users/test/project:one", "work", "/tmp/agent");
    const second = getProfileSessionDirPath("/Users/test/project:one", "work", "/tmp/agent");

    expect(first).toBe(second);
    expect(first).toBe("/tmp/agent/profiles/work/sessions/--Users-test-project-one--");
  });

  it("preserves the legacy default path calculation", () => {
    const agentDir = "/tmp/agent";
    const cwd = "/workspace/project";

    expect(getDefaultSessionDirPath(cwd, agentDir)).toBe(
      "/tmp/agent/sessions/--workspace-project--",
    );
  });

  it("does not create directories during profile path calculation", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-session-storage-"));
    tempDirs.push(agentDir);
    const profileRoot = join(agentDir, "profiles");

    getProfileSessionDirPath("/workspace/project", "work", agentDir);

    expect(existsSync(profileRoot)).toBe(false);
  });

  it("creates only the requested profile session directory", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-session-storage-"));
    tempDirs.push(agentDir);

    const sessionDir = getProfileSessionDir("/workspace/project", "work", agentDir);

    expect(existsSync(sessionDir)).toBe(true);
    expect(existsSync(join(agentDir, "profiles", "personal"))).toBe(false);
  });

  it("recognizes profile defaults for session presentation", () => {
    expect(
      isProfileSessionDirPath(
        "/workspace/project",
        "/tmp/agent/profiles/work/sessions/--workspace-project--",
      ),
    ).toBe(true);
    expect(isProfileSessionDirPath("/workspace/project", "/tmp/custom/sessions")).toBe(false);
  });
});
