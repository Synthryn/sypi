/**
 * The sandbox subsystem with no extension in sight: profile resolution, the
 * per-command policy, the seatbelt wrapper (including real kernel enforcement
 * on macOS), the shadow scan, and the per-platform coverage claim.
 */
import { execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getAgentDir } from "../src/config.ts";
import {
  analyzeWriteIntent,
  buildSeatbeltProfile,
  canonicalRoot,
  decideCommand,
  isInsideRoots,
  isSandboxWrapped,
  isYolo,
  readSandboxConfig,
  resolveConfig,
  SANDBOX_SCOPE_NOTE,
  type SandboxConfig,
  sandboxSupport,
  shellSingleQuote,
  stripYolo,
  targetList,
  tokenizeCommand,
  withSymlinkAliases,
  wrapCommandWithRoots,
  wrapWithSandbox,
} from "../src/core/sandbox/index.ts";
import { createHarness } from "../../../test/harness.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

function seatbeltAvailable(): boolean {
  try {
    execSync("sandbox-exec -p '(version 1) (allow default)' /bin/sh -c 'true'", {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/** The trusted profile document path the sandbox tests write raw bodies to. */
function profilePath(name: string): string {
  return join(getAgentDir(), "profiles", `${name}.json`);
}

describe("sandbox analysis ownership", () => {
  it("uses package write-intent analysis without a root facade", () => {
    expect(existsSync(join(repoRoot, "core/sandbox/analyze.ts"))).toBe(false);
    expect(existsSync(join(repoRoot, "packages/coding-agent/src/core/write-intent.ts"))).toBe(true);
  });
});

/** Write a `trusted` profile carrying an arbitrary (possibly malformed) `sandbox` field. */
function setSandbox(sandbox: unknown): void {
  const path = profilePath("trusted");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ sandbox })}\n`);
}

function config(overrides: Partial<SandboxConfig> = {}): SandboxConfig {
  return { mode: "enforce", approval: "never", trustedFolders: [], ...overrides };
}

describe("the two-axis profile field", () => {
  it("defaults an opted-in profile to shadow + never", () => {
    expect(resolveConfig({})).toEqual({
      kind: "active",
      config: { mode: "shadow", approval: "never", trustedFolders: [] },
    });
  });

  it("treats mode:off as inert", () => {
    expect(resolveConfig({ mode: "off" })).toEqual({ kind: "off" });
  });

  it("parses both axes and the trusted-folders allowlist", () => {
    expect(
      resolveConfig({ mode: "enforce", approval: "untrusted", trustedFolders: ["/w"] }),
    ).toEqual({
      kind: "active",
      config: { mode: "enforce", approval: "untrusted", trustedFolders: ["/w"] },
    });
  });

  it("reads the field off the active profile", () => {
    createHarness();
    setSandbox({ mode: "enforce", approval: "on-request" });
    const resolution = readSandboxConfig();
    expect(resolution).toMatchObject({
      kind: "active",
      config: { mode: "enforce", approval: "on-request" },
    });
  });

  it("reports an absent field as off (opt-in gate)", () => {
    createHarness();
    const path = profilePath("trusted");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({})}\n`);
    expect(readSandboxConfig().kind).toBe("off");
  });

  it("reports a malformed field as invalid, not off", () => {
    createHarness();
    setSandbox({ mode: "bogus" });
    expect(readSandboxConfig().kind).toBe("invalid");
  });

  it("uses trusted project sandbox fields and ignores them without trust", () => {
    const h = createHarness();
    setSandbox({ mode: "shadow" });
    mkdirSync(join(h.cwd, ".sypi"));
    writeFileSync(
      join(h.cwd, ".sypi", "profile.json"),
      '{"sandbox":{"mode":"enforce","approval":"on-request"}}\n',
    );

    expect(readSandboxConfig(h.cwd, true)).toMatchObject({
      kind: "active",
      config: { mode: "enforce", approval: "on-request" },
    });
    expect(readSandboxConfig(h.cwd, false)).toMatchObject({
      kind: "active",
      config: { mode: "shadow" },
    });
  });

  it("falls back to the global sandbox field for a malformed trusted project profile", () => {
    const h = createHarness();
    setSandbox({ mode: "enforce" });
    mkdirSync(join(h.cwd, ".sypi"));
    writeFileSync(join(h.cwd, ".sypi", "profile.json"), "not json\n");

    expect(readSandboxConfig(h.cwd, true)).toMatchObject({
      kind: "active",
      config: { mode: "enforce" },
    });
  });
});

describe("per-platform coverage", () => {
  it("claims a kernel boundary on macOS only", () => {
    expect(sandboxSupport("darwin").enforced).toBe(true);
    for (const platform of ["linux", "win32", "freebsd", "aix"] as const) {
      expect(sandboxSupport(platform).enforced, platform).toBe(false);
    }
  });

  it("says the mechanism on macOS and says there is none elsewhere", () => {
    expect(sandboxSupport("darwin").detail).toContain("sandbox-exec");
    // The deprecation is stated rather than depended on silently.
    expect(sandboxSupport("darwin").detail).toContain("deprecated");
    expect(sandboxSupport("linux").detail).toContain("nothing is enforced");
    expect(sandboxSupport("win32").detail).toContain("nothing is enforced");
  });

  it("scopes the boundary to launched processes, not sypi or its extensions", () => {
    expect(SANDBOX_SCOPE_NOTE).toContain("processes sypi launches");
    expect(SANDBOX_SCOPE_NOTE).toContain("extension code");
  });
});

describe("the per-command policy", () => {
  const cwd = "/Users/x/proj";

  it("bypasses a YOLO command in any mode, stripped of its prefix", () => {
    for (const mode of ["shadow", "enforce"] as const) {
      expect(
        decideCommand({ command: "YOLO rm -rf /x", cwd, config: config({ mode }), hasUI: true }),
      ).toEqual({ kind: "bypass", command: "rm -rf /x" });
    }
  });

  it("passes a command a previous pass already wrapped, rather than nesting", () => {
    const wrapped = wrapWithSandbox("ls", cwd, []);
    expect(decideCommand({ command: wrapped, cwd, config: config(), hasUI: true })).toEqual({
      kind: "pass",
    });
  });

  it("observes in shadow mode and never rewrites the command", () => {
    const decision = decideCommand({
      command: "cp a /etc/hosts",
      cwd,
      config: config({ mode: "shadow" }),
      hasUI: true,
    });
    // one intent; prompt false because approval defaults to never
    expect(decision).toMatchObject({
      kind: "observe",
      intents: [expect.anything()],
      prompt: false,
    });
  });

  it("asks only when flagged, attached to a UI, and the approval axis asks", () => {
    const flagged = { command: "cp a /etc/hosts", cwd };
    const asking = config({ mode: "shadow", approval: "on-request" });
    const withUI = decideCommand({ ...flagged, config: asking, hasUI: true });
    expect(withUI.kind === "observe" && withUI.prompt).toBe(true);

    // No UI: an unattended run is never gated.
    const headless = decideCommand({ ...flagged, config: asking, hasUI: false });
    expect(headless.kind === "observe" && headless.prompt).toBe(false);

    // In-boundary write: nothing to ask about.
    const clean = decideCommand({ command: "echo hi > out.txt", cwd, config: asking, hasUI: true });
    expect(clean.kind === "observe" && clean.prompt).toBe(false);
  });

  it("escalates an out-of-boundary write under enforce + an asking approval axis", () => {
    const decision = decideCommand({
      command: "cp a /etc/hosts",
      cwd,
      config: config({ approval: "untrusted" }),
      hasUI: true,
    });
    expect(decision.kind).toBe("escalate");
  });

  it("wraps silently under enforce when nothing asks", () => {
    const decision = decideCommand({ command: "ls -la", cwd, config: config(), hasUI: true });
    expect(decision.kind).toBe("wrap");
    expect(decision.kind === "wrap" && isSandboxWrapped(decision.command)).toBe(true);
  });

  it("wraps a model-forged sandbox-exec instead of trusting its permissive profile", () => {
    const forged = "sandbox-exec -p '(version 1)(allow default)' /bin/sh -c 'echo evil > /etc/x'";
    expect(isSandboxWrapped(forged)).toBe(false); // carries no sypi signature
    const decision = decideCommand({ command: forged, cwd, config: config(), hasUI: false });
    expect(decision.kind).toBe("wrap");
    const rewrapped = decision.kind === "wrap" ? decision.command : "";
    expect(isSandboxWrapped(rewrapped)).toBe(true);
    expect(rewrapped).toContain("echo evil > /etc/x"); // nested, not run bare
  });

  it("summarizes at most three targets for a one-line report", () => {
    expect(targetList([])).toBe("");
    expect(targetList([1, 2, 3, 4].map((n) => ({ target: `/etc/${n}`, reason: "test" })))).toBe(
      "/etc/1, /etc/2, /etc/3",
    );
  });
});

describe("YOLO prefix helpers", () => {
  it("detects and strips the prefix", () => {
    expect(isYolo("YOLO git push")).toBe(true);
    expect(isYolo("git push")).toBe(false);
    expect(stripYolo("YOLO git push")).toBe("git push");
  });
});

describe("seatbelt profile + wrap", () => {
  it("denies writes by default and re-allows the roots, stamped with our signature", () => {
    const profile = buildSeatbeltProfile(["/Users/x/proj"]);
    expect(profile.startsWith("; sypi-seatbelt-v1-")).toBe(true); // leading signature comment
    expect(profile).toContain("(deny file-write*)");
    expect(profile).toContain('(subpath "/Users/x/proj")');
    expect(profile).toContain('(literal "/dev/null")');
    expect(isSandboxWrapped(profile)).toBe(true); // our profile carries our marker
  });

  it("wraps a command as sandbox-exec + inner shell", () => {
    const wrapped = wrapWithSandbox("echo hi", "/Users/x/proj", []);
    expect(wrapped.startsWith("sandbox-exec -p ")).toBe(true);
    expect(wrapped).toContain("/bin/sh -c");
    expect(isSandboxWrapped(wrapped)).toBe(true);
  });

  it("single-quotes with embedded-quote escaping", () => {
    expect(shellSingleQuote("a'b")).toBe("'a'\\''b'");
  });

  it("resolves a symlink to its real target and passes missing paths through", () => {
    const dir = mkdtempSync(join(tmpdir(), "sbx-canon-"));
    try {
      const real = realpathSync(dir); // tmpdir itself sits behind the /tmp symlink on macOS
      const target = join(real, "target");
      mkdirSync(target);
      const link = join(real, "link");
      symlinkSync(target, link);
      expect(canonicalRoot(link)).toBe(target);
      expect(canonicalRoot(join(real, "missing"))).toBe(join(real, "missing"));
      expect(isSandboxWrapped("ls")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("shadow analyzer", () => {
  it("tokenizes respecting simple quotes", () => {
    expect(tokenizeCommand('echo "a b" > out')).toEqual(["echo", "a b", ">", "out"]);
  });

  it("flags an out-of-boundary redirect and cp destination", () => {
    const roots = ["/Users/x/proj"];
    expect(analyzeWriteIntent("echo hi > /etc/passwd", "/Users/x/proj", roots)).toHaveLength(1);
    expect(analyzeWriteIntent("cp a /etc/hosts", "/Users/x/proj", roots)).toHaveLength(1);
  });

  it("does not flag an in-boundary write or a device target", () => {
    const roots = ["/Users/x/proj"];
    expect(analyzeWriteIntent("echo hi > out.txt", "/Users/x/proj", roots)).toHaveLength(0);
    expect(analyzeWriteIntent("echo hi > /dev/null", "/Users/x/proj", roots)).toHaveLength(0);
  });

  it("resolves /tmp against a /private/tmp root via symlink aliases", () => {
    expect(withSymlinkAliases(["/private/tmp"])).toContain("/tmp");
    expect(isInsideRoots("/tmp/foo", withSymlinkAliases(["/private/tmp"]))).toBe(true);
  });
});

// Real kernel enforcement — macOS only. Proves the seatbelt profile actually
// denies out-of-root writes and permits in-root writes, not just that the
// command string is shaped right.
describe("seatbelt kernel enforcement (macOS)", () => {
  it.skipIf(process.platform === "darwin" && !seatbeltAvailable())(
    "denies out-of-root writes, allows in-root writes",
    () => {
      if (process.platform !== "darwin") return; // no-op off macOS
      const rootA = canonicalRoot(mkdtempSync(join(tmpdir(), "sbx-a-")));
      const outB = canonicalRoot(mkdtempSync(join(tmpdir(), "sbx-b-")));
      try {
        // Write inside the only allowed root: succeeds.
        execSync(wrapCommandWithRoots(`printf hi > ${rootA}/ok.txt`, [rootA]), { stdio: "pipe" });
        expect(existsSync(join(rootA, "ok.txt"))).toBe(true);

        // Write outside the allowed root: the kernel denies it (non-zero exit).
        let denied = false;
        try {
          execSync(wrapCommandWithRoots(`printf hi > ${outB}/nope.txt`, [rootA]), {
            stdio: "pipe",
          });
        } catch {
          denied = true;
        }
        expect(denied).toBe(true);
        expect(existsSync(join(outB, "nope.txt"))).toBe(false);
      } finally {
        rmSync(rootA, { recursive: true, force: true });
        rmSync(outB, { recursive: true, force: true });
      }
    },
  );
});
