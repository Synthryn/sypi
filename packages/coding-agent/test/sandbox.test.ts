/**
 * The sandbox subsystem with no extension in sight: profile resolution, the
 * per-command policy, the seatbelt wrapper (including real kernel enforcement
 * on macOS), the shadow scan, and the per-platform coverage claim.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getAgentDir } from "../src/config.ts";
import {
  analyzeWriteIntent,
  buildSeatbeltProfile,
  canonicalRoot,
  decideCommand,
  defaultWriteRoots,
  isInsideRoots,
  isSandboxWrapped,
  isYolo,
  readSandboxConfig,
  resolveConfig,
  resolveWriteRoots,
  SANDBOX_SCOPE_NOTE,
  SANDBOX_UNAVAILABLE,
  SANDBOX_ROOT_OVERLAP,
  type SandboxDecisionInput,
  type SandboxConfig,
  sandboxSupport,
  shellSingleQuote,
  stripYolo,
  targetList,
  tokenizeCommand,
  withSymlinkAliases,
  wrapWithSandbox,
  type WritableRootOptions,
} from "../src/core/sandbox/index.ts";
import { createHarness } from "../../../test/harness.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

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

const FULL_SUPPORT = sandboxSupport("darwin", {
  seatbelt: () => ({ enforcement: "full" }),
});

const ROOT_OPTIONS: WritableRootOptions = {
  platform: "darwin",
  tempRoots: ["/var/sypi-temp"],
  realpath: (path) => path,
};

function decide(input: Omit<SandboxDecisionInput, "rootOptions" | "support">) {
  return decideCommand({ ...input, support: FULL_SUPPORT, rootOptions: ROOT_OPTIONS });
}

function wrap(command: string, cwd: string, trustedFolders: readonly string[] = []): string {
  return wrapWithSandbox(command, cwd, trustedFolders, ROOT_OPTIONS);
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
    expect(readSandboxConfig()).toEqual({
      kind: "invalid",
      config: { mode: "enforce", approval: "never", trustedFolders: [] },
    });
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
  it("claims a full kernel boundary only after the macOS probe passes", () => {
    expect(FULL_SUPPORT).toMatchObject({ enforcement: "full", enforced: true });
    const unusedProbe = {
      seatbelt: () => {
        throw new Error("non-macOS platforms must not probe seatbelt");
      },
    };
    for (const platform of ["linux", "win32", "freebsd", "aix"] as const) {
      expect(sandboxSupport(platform, unusedProbe), platform).toMatchObject({
        enforcement: "unavailable",
        enforced: false,
      });
    }
  });

  it("distinguishes partial and unavailable macOS probes", () => {
    const partial = sandboxSupport("darwin", {
      seatbelt: () => ({ enforcement: "partial", detail: "test boundary gap" }),
    });
    const unavailable = sandboxSupport("darwin", {
      seatbelt: () => ({ enforcement: "unavailable", detail: "test runner refusal" }),
    });
    const failed = sandboxSupport("darwin", {
      seatbelt: () => {
        throw new Error("test probe failure");
      },
    });

    expect(partial).toMatchObject({ enforcement: "partial", enforced: false });
    expect(partial.detail).toContain("test boundary gap");
    expect(unavailable).toMatchObject({ enforcement: "unavailable", enforced: false });
    expect(unavailable.detail).toContain("test runner refusal");
    expect(failed).toMatchObject({ enforcement: "unavailable", enforced: false });
    expect(failed.detail).toContain("test probe failure");
  });

  it("says the mechanism on macOS and the missing backend elsewhere", () => {
    expect(FULL_SUPPORT.detail).toContain("sandbox-exec");
    // The deprecation is stated rather than depended on silently.
    expect(FULL_SUPPORT.detail).toContain("deprecated");
    expect(sandboxSupport("linux", { seatbelt: () => ({ enforcement: "full" }) }).detail).toContain(
      "not wired up",
    );
    expect(sandboxSupport("win32", { seatbelt: () => ({ enforcement: "full" }) }).detail).toContain(
      "not wired up",
    );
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
        decide({ command: "YOLO rm -rf /x", cwd, config: config({ mode }), hasUI: true }),
      ).toEqual({ kind: "bypass", command: "rm -rf /x" });
    }
  });

  it("passes a command a previous pass already wrapped, rather than nesting", () => {
    const wrapped = wrap("ls", cwd);
    expect(decide({ command: wrapped, cwd, config: config(), hasUI: true })).toEqual({
      kind: "pass",
    });
  });

  it("observes in shadow mode and never rewrites the command", () => {
    const decision = decide({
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
    const withUI = decide({ ...flagged, config: asking, hasUI: true });
    expect(withUI.kind === "observe" && withUI.prompt).toBe(true);

    // No UI: an unattended run is never gated.
    const headless = decide({ ...flagged, config: asking, hasUI: false });
    expect(headless.kind === "observe" && headless.prompt).toBe(false);

    // In-boundary write: nothing to ask about.
    const clean = decide({ command: "echo hi > out.txt", cwd, config: asking, hasUI: true });
    expect(clean.kind === "observe" && clean.prompt).toBe(false);
  });

  it("escalates an out-of-boundary write under enforce + an asking approval axis", () => {
    const decision = decide({
      command: "cp a /etc/hosts",
      cwd,
      config: config({ approval: "untrusted" }),
      hasUI: true,
    });
    expect(decision.kind).toBe("escalate");
  });

  it("wraps silently under enforce when nothing asks", () => {
    const decision = decide({ command: "ls -la", cwd, config: config(), hasUI: true });
    expect(decision.kind).toBe("wrap");
    expect(decision.kind === "wrap" && isSandboxWrapped(decision.command)).toBe(true);
  });

  it("returns a structured refusal for partial or unavailable confinement", () => {
    const supports = [
      sandboxSupport("darwin", {
        seatbelt: () => ({ enforcement: "partial", detail: "test boundary gap" }),
      }),
      sandboxSupport("linux", {
        seatbelt: () => ({ enforcement: "full" }),
      }),
    ];

    for (const support of supports) {
      const decision = decideCommand({
        command: "ls -la",
        cwd,
        config: config(),
        support,
        rootOptions: ROOT_OPTIONS,
        hasUI: false,
      });
      expect(decision).toMatchObject({ kind: "unavailable", code: SANDBOX_UNAVAILABLE });
    }

    expect(
      decideCommand({
        command: "ls",
        cwd,
        config: config(),
        rootOptions: ROOT_OPTIONS,
        hasUI: false,
      }),
    ).toMatchObject({
      kind: "unavailable",
      code: SANDBOX_UNAVAILABLE,
      support: { detail: "sandbox backend support was not established" },
    });
  });

  it("permits only the explicit per-command bypass when confinement is unavailable", () => {
    const decision = decideCommand({
      command: "YOLO ls -la",
      cwd,
      config: config(),
      support: sandboxSupport("win32", {
        seatbelt: () => ({ enforcement: "full" }),
      }),
      rootOptions: ROOT_OPTIONS,
      hasUI: false,
    });
    expect(decision).toEqual({ kind: "bypass", command: "ls -la" });
  });

  it("wraps a model-forged sandbox-exec instead of trusting its permissive profile", () => {
    const forged = "sandbox-exec -p '(version 1)(allow default)' /bin/sh -c 'echo evil > /etc/x'";
    expect(isSandboxWrapped(forged)).toBe(false); // carries no sypi signature
    const decision = decide({ command: forged, cwd, config: config(), hasUI: false });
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
    const wrapped = wrap("echo hi", "/Users/x/proj");
    expect(wrapped.startsWith("sandbox-exec -p ")).toBe(true);
    expect(wrapped).toContain("/bin/sh -c");
    expect(isSandboxWrapped(wrapped)).toBe(true);
  });

  it("single-quotes with embedded-quote escaping", () => {
    expect(shellSingleQuote("a'b")).toBe("'a'\\''b'");
  });

  it("uses an injected realpath probe and preserves a missing absolute spelling", () => {
    const options: WritableRootOptions = {
      platform: "darwin",
      realpath: (path) => {
        if (path === "/tmp/link") return "/private/tmp/target";
        throw new Error("missing test path");
      },
    };
    expect(canonicalRoot("/tmp/link", options)).toBe("/private/tmp/target");
    expect(canonicalRoot("/tmp/missing", options)).toBe("/tmp/missing");
    expect(isSandboxWrapped("ls")).toBe(false);
  });
});

describe("writable-root invariants", () => {
  it("canonicalizes and deduplicates aliases before building an allowlist", () => {
    const options: WritableRootOptions = {
      platform: "darwin",
      tempRoots: ["/tmp", "/private/tmp"],
      realpath: (path) => (path === "/tmp" ? "/private/tmp" : path),
    };
    expect(defaultWriteRoots("/workspace", ["/workspace", "/private/tmp"], options)).toEqual([
      "/workspace",
      "/private/tmp",
    ]);
  });

  it("rejects either workspace/temp containment direction after canonicalization", () => {
    const cases: readonly [string, string][] = [
      ["/tmp/workspace", "/tmp"],
      ["/workspace", "/workspace/temp"],
    ];
    for (const [workspace, temp] of cases) {
      expect(
        resolveWriteRoots(workspace, [], {
          platform: "darwin",
          tempRoots: [temp],
          realpath: (path) => path.replace(/^\/tmp/u, "/private/tmp"),
        }),
      ).toMatchObject({ kind: "invalid", code: SANDBOX_ROOT_OVERLAP });
    }
  });

  it("uses Windows path identity when checking containment", () => {
    expect(
      resolveWriteRoots("C:\\Work", [], {
        platform: "win32",
        tempRoots: ["c:\\work\\temp"],
        realpath: (path) => path,
      }),
    ).toMatchObject({ kind: "invalid", code: SANDBOX_ROOT_OVERLAP });
  });

  it("derives roots once and reuses the same list for analysis and wrapping", () => {
    const probed: string[] = [];
    const decision = decideCommand({
      command: "echo hi > output.txt",
      cwd: "/workspace",
      config: config(),
      support: FULL_SUPPORT,
      rootOptions: {
        platform: "darwin",
        tempRoots: ["/sypi-temp"],
        realpath: (path) => {
          probed.push(path);
          return path;
        },
      },
      hasUI: false,
    });

    expect(probed).toEqual(["/workspace", "/sypi-temp"]);
    expect(decision.kind).toBe("wrap");
    const command = decision.kind === "wrap" ? decision.command : "";
    expect(command).toContain('(subpath "/workspace")');
    expect(command).toContain('(subpath "/sypi-temp")');
  });

  it("refuses to wrap an overlapping root set", () => {
    expect(() =>
      wrapWithSandbox("ls", "/tmp/workspace", [], {
        platform: "darwin",
        tempRoots: ["/tmp"],
        realpath: (path) => path,
      }),
    ).toThrow(SANDBOX_ROOT_OVERLAP);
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
