import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentDir,
  jardopiHome,
  projectDir,
  projectOverrideDir,
  projectSlug,
  stateDir,
} from "../../core/paths.ts";
import { createHarness } from "../harness.ts";

describe("core/paths", () => {
  it("respects PI_CODING_AGENT_DIR and roots jardopi home under it", () => {
    const h = createHarness();
    expect(agentDir()).toBe(h.home);
    expect(jardopiHome()).toBe(join(h.home, "jardopi"));
  });

  it("makes stable, distinct project slugs", () => {
    const a = projectSlug("/tmp/project-a");
    const b = projectSlug("/tmp/project-b");
    expect(a).toBe(projectSlug("/tmp/project-a"));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^project-a-[0-9a-f]{8}$/);
  });

  it("creates state and project dirs on demand", () => {
    const h = createHarness();
    const logs = stateDir("logs");
    expect(existsSync(logs)).toBe(true);
    const proj = projectDir("checkpoints", "/tmp/some-repo");
    expect(existsSync(proj)).toBe(true);
    expect(proj.startsWith(join(h.home, "jardopi", "checkpoints"))).toBe(true);
  });

  it("resolves the .pi/jardopi override only when present", () => {
    const h = createHarness();
    expect(projectOverrideDir(h.cwd)).toBeUndefined();
    mkdirSync(join(h.cwd, ".pi", "jardopi"), { recursive: true });
    expect(projectOverrideDir(h.cwd)).toBe(join(h.cwd, ".pi", "jardopi"));
  });
});
