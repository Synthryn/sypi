import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { versionLine } from "../../../../apps/sypi/src/cli/version.ts";

describe("versionLine", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sypi-version-"));
    vi.stubEnv("SYPI_HOME", dir);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows the stable channel by default", async () => {
    expect(await versionLine({ workspace: dir })).toMatch(/^sypi \S+ \(stable\)$/u);
  });

  it("shows the channel the config file sets", async () => {
    const config = join(dir, "c.toml");
    writeFileSync(config, '[update]\nchannel = "beta"\n');
    expect(await versionLine({ config, workspace: dir })).toMatch(/\(beta\)$/u);
  });

  it("falls back to stable when the config file is unreadable", async () => {
    const config = join(dir, "c.toml");
    writeFileSync(config, "[update\nchannel = ");
    expect(await versionLine({ config, workspace: dir })).toMatch(/\(stable\)$/u);
  });

  it("shows the channel the active profile sets", async () => {
    mkdirSync(join(dir, "config", "profiles", "work"), { recursive: true });
    writeFileSync(join(dir, "config", "p.toml"), '[profiles]\nactive = "work"\n');
    writeFileSync(
      join(dir, "config", "profiles", "work", "u.toml"),
      '[update]\nchannel = "beta"\n',
    );
    expect(await versionLine({ workspace: dir })).toMatch(/\(beta\)$/u);
  });

  it("shows stable when the config file named does not exist", async () => {
    expect(await versionLine({ config: join(dir, "missing.toml"), workspace: dir })).toMatch(
      /\(stable\)$/u,
    );
  });
});
