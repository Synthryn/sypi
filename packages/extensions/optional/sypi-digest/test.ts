import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import digest, { digestStatePath, formatDigest, readDigestConfig, runDigest } from "./index.js";

let harness: Harness;
let previousPath: string | undefined;
let fakeMode: string | undefined;

beforeEach(() => {
  harness = createHarness();
  previousPath = process.env["PATH"];
  const bin = join(harness.home, "bin");
  mkdirSync(bin, { recursive: true });
  fakeMode = join(harness.home, "git-mode");
  writeFileSync(fakeMode, "first", "utf8");
  const fakeGit = join(bin, "git");
  writeFileSync(
    fakeGit,
    `#!/usr/bin/env node\nimport { readFileSync } from "node:fs";\nconst mode = readFileSync(process.env.SYPI_DIGEST_MODE, "utf8");\nconst args = process.argv.slice(2).join(" ");\nif (args.includes("rev-parse")) process.stdout.write(mode === "first" ? "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\n" : "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\\n");\nelse if (args.includes("rev-list")) process.stdout.write("2\\n");\nelse if (args.includes(" log ") || args.startsWith("-C ")) process.stdout.write("bbbbbbb\\x1ffeat: digest\\naaaaaaa\\x1ffix: baseline\\n");\n`,
    "utf8",
  );
  chmodSync(fakeGit, 0o755);
  process.env["PATH"] = `${bin}:${previousPath ?? ""}`;
  process.env["SYPI_DIGEST_MODE"] = fakeMode;
});

afterEach(() => {
  if (previousPath === undefined) delete process.env["PATH"];
  else process.env["PATH"] = previousPath;
  delete process.env["SYPI_DIGEST_MODE"];
  harness.cleanup();
});

describe("sypi-digest", () => {
  it("uses host-scoped settings and package-owned state", () => {
    expect(readDigestConfig(harness.ctx)).toEqual({
      gitTimeoutMs: 2000,
      maxShown: 10,
      subjectMax: 72,
    });
    harness.scopedSettings.set("digest", { gitTimeoutMs: 3000, maxShown: 2, subjectMax: 20 });
    expect(readDigestConfig(harness.ctx)).toEqual({
      gitTimeoutMs: 3000,
      maxShown: 2,
      subjectMax: 20,
    });
    expect(digestStatePath(harness.cwd)).toMatch(
      /digest\/sypi-test-[A-Za-z0-9]+-[0-9a-f]{8}\/state\.json$/,
    );
  });

  it("runs hermetic git through host execution and recaps only after its baseline", async () => {
    await harness.load(digest);
    await harness.emit("session_start", { type: "session_start" });
    expect(harness.notifications).toEqual([]);
    expect(readFileSync(digestStatePath(harness.cwd), "utf8")).toContain("aaaaaaaa");
    writeFileSync(fakeMode ?? "", "second", "utf8");
    await runDigest(harness.pi, harness.ctx);
    expect(harness.notifications).toEqual([
      { message: expect.stringContaining("2 commits since last session:"), level: "info" },
    ]);
  });

  it("keeps the baseline when rendering the digest fails", async () => {
    await harness.load(digest);
    await harness.emit("session_start", { type: "session_start" });
    writeFileSync(fakeMode ?? "", "second", "utf8");
    const before = readFileSync(digestStatePath(harness.cwd), "utf8");
    const failingContext = {
      ...harness.ctx,
      ui: {
        ...harness.ctx.ui,
        notify: () => {
          throw new Error("render failed");
        },
      },
    };

    await expect(runDigest(harness.pi, failingContext)).rejects.toThrow("render failed");

    expect(readFileSync(digestStatePath(harness.cwd), "utf8")).toBe(before);
  });

  it("formats only valid commits and exact overflow", () => {
    expect(
      formatDigest(
        [
          { hash: "1234567", subject: "long subject" },
          { hash: "7654321", subject: "two" },
        ],
        3,
        { gitTimeoutMs: 1, maxShown: 1, subjectMax: 5 },
      ),
    ).toContain("...and 2 more");
  });
});
