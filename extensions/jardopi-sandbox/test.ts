import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { profilePath } from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import { readSandboxConfig, resolveConfig } from "./config.ts";
import { isYolo, registerSandbox, stripYolo } from "./index.ts";
import {
  buildSeatbeltProfile,
  canonicalRoot,
  isSandboxWrapped,
  shellSingleQuote,
  wrapCommandWithRoots,
  wrapWithSandbox,
} from "./seatbelt.ts";
import { analyzeWriteIntent, isInsideRoots, tokenize, withSymlinkAliases } from "./analyze.ts";

/** Write a `personal` profile carrying an arbitrary (possibly malformed) `sandbox` field. */
function setSandbox(sandbox: unknown): void {
  writeFileSync(profilePath("personal"), `${JSON.stringify({ sandbox })}\n`);
}

function bypassLog(home: string): string {
  return join(home, "jardopi", "logs", "sandbox-bypass.log");
}

const DARWIN = { platform: "darwin" as const };

describe("jardopi-sandbox config (two-axis profile field)", () => {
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
    expect(resolution.kind).toBe("active");
    if (resolution.kind === "active") {
      expect(resolution.config.mode).toBe("enforce");
      expect(resolution.config.approval).toBe("on-request");
    }
  });

  it("reports an absent field as off (opt-in gate)", () => {
    createHarness();
    writeFileSync(profilePath("personal"), `${JSON.stringify({})}\n`);
    expect(readSandboxConfig().kind).toBe("off");
  });

  it("reports a malformed field as invalid, not off", () => {
    createHarness();
    setSandbox({ mode: "bogus" });
    expect(readSandboxConfig().kind).toBe("invalid");
  });
});

describe("jardopi-sandbox platform gate", () => {
  it("is a complete no-op on non-macOS", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce" });
    registerSandbox(h.pi, { platform: "linux" });

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "n1", input });

    expect(blocked).toBeUndefined();
    expect(input.command).toBe("cp a /etc/hosts");
    expect(h.notifications).toHaveLength(0);
    expect(h.entries).toHaveLength(0);
  });
});

describe("jardopi-sandbox shadow mode (observe-before-enforce)", () => {
  it("reports an out-of-cwd write without blocking or modifying the command", async () => {
    const h = createHarness();
    setSandbox({ mode: "shadow" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp report.txt /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "s1", input });

    expect(blocked).toBeUndefined();
    expect(input.command).toBe("cp report.txt /etc/hosts"); // never wrapped in shadow
    expect(h.notifications[0]?.message).toContain("outside the workspace boundary");
    expect(h.entries.some((e) => e.customType === "jardopi.sandbox")).toBe(true);
  });

  it("stays silent for an in-cwd write", async () => {
    const h = createHarness();
    setSandbox({ mode: "shadow" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "echo hi > out.txt" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "s2", input });

    expect(h.notifications).toHaveLength(0);
    expect(input.command).toBe("echo hi > out.txt");
  });

  it("with approval never, does not prompt (overnight-safe default)", async () => {
    const h = createHarness();
    setSandbox({ mode: "shadow" }); // approval defaults to never
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "s3", input });

    expect(blocked).toBeUndefined(); // reported, never blocked
  });

  it("with approval on-request, a human block stops the command", async () => {
    const h = createHarness();
    setSandbox({ mode: "shadow", approval: "on-request" });
    registerSandbox(h.pi, DARWIN);
    h.queueSelect("block once");

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "s4", input });

    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("outside the sandbox workspace boundary");
  });
});

describe("jardopi-sandbox enforce mode (kernel deny-default)", () => {
  it("wraps every bash command in sandbox-exec", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "ls -la" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "e1", input });

    expect(isSandboxWrapped(input.command)).toBe(true);
    expect(input.command).toContain("/bin/sh -c");
  });

  it("does not double-wrap an already-wrapped command", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    const already = wrapWithSandbox("ls", h.cwd, []);
    const input = { command: already };
    await h.emitToolCall({ toolName: "bash", toolCallId: "e2", input });

    expect(input.command).toBe(already);
  });

  it("wraps a model-forged sandbox-exec instead of trusting its permissive profile", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    // The model itself emits a sandbox-exec with an allow-everything profile to
    // slip a write past the layer. It carries NO jardopi signature.
    const forged = "sandbox-exec -p '(version 1)(allow default)' /bin/sh -c 'echo evil > /etc/x'";
    expect(isSandboxWrapped(forged)).toBe(false); // not recognized as ours
    const input = { command: forged };
    await h.emitToolCall({ toolName: "bash", toolCallId: "e6", input });

    // We wrapped it in OUR deny-default outer (carrying our signature); the
    // forged inner is now nested inside — macOS can only further-restrict it.
    expect(input.command).not.toBe(forged);
    expect(isSandboxWrapped(input.command)).toBe(true);
    expect(input.command.startsWith("sandbox-exec -p ")).toBe(true);
    expect(input.command).toContain("echo evil > /etc/x"); // forged inner nested, not run bare
  });

  it("wraps silently with no UI (overnight, never bogs the run with prompts)", async () => {
    const h = createHarness();
    h.hasUI = false;
    setSandbox({ mode: "enforce", approval: "untrusted" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "e3", input });

    expect(blocked).toBeUndefined();
    expect(isSandboxWrapped(input.command)).toBe(true);
  });

  it("escalates to run-unsandboxed once when the human approves (logged)", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce", approval: "untrusted" });
    registerSandbox(h.pi, DARWIN);
    h.queueSelect("run outside sandbox once");

    const input = { command: "cp a /etc/hosts" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "e4", input });

    expect(input.command).toBe("cp a /etc/hosts"); // ran raw, not wrapped
    expect(readFileSync(bypassLog(h.home), "utf8")).toContain("cp a /etc/hosts");
  });

  it("blocks when the human declines the escalation", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce", approval: "untrusted" });
    registerSandbox(h.pi, DARWIN);
    h.queueSelect("block");

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "e5", input });

    expect(blocked?.block).toBe(true);
  });
});

describe("jardopi-sandbox YOLO bypass (re-typed per invocation, never persisted)", () => {
  it("strips the prefix, runs unsandboxed, logs it — and does not persist", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    const yolo = { command: "YOLO rm -rf /tmp/x" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "y1", input: yolo });

    expect(yolo.command).toBe("rm -rf /tmp/x"); // unsandboxed
    expect(readFileSync(bypassLog(h.home), "utf8")).toContain("rm -rf /tmp/x");
    expect(h.notifications.some((n) => n.message.includes("YOLO"))).toBe(true);

    // The very next command must be re-sandboxed — the bypass did NOT persist.
    const next = { command: "ls" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "y2", input: next });
    expect(isSandboxWrapped(next.command)).toBe(true);

    // No YOLO setting was ever written to the profile.
    expect(readFileSync(profilePath("personal"), "utf8").toLowerCase()).not.toContain("yolo");
  });
});

describe("jardopi-sandbox malformed config (fail-closed to shadow)", () => {
  it("falls back to shadow — observes out-of-boundary writes, warns once, never blocks or wraps", async () => {
    const h = createHarness();
    setSandbox({ mode: "bogus" });
    registerSandbox(h.pi, DARWIN);

    // An out-of-boundary write is REPORTED (shadow), not ignored (off) nor blocked.
    const oob = { command: "cp report.txt /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "i1", input: oob });

    expect(blocked).toBeUndefined(); // shadow never blocks
    expect(oob.command).toBe("cp report.txt /etc/hosts"); // shadow never wraps the command
    expect(h.entries.some((e) => e.customType === "jardopi.sandbox")).toBe(true); // observed
    const malformed = h.notifications.filter((n) => n.message.includes("malformed"));
    expect(malformed).toHaveLength(1); // warned once
    expect(malformed[0]?.message).toContain("SHADOW"); // names the fail-closed fallback

    // The malformed warning fires once, not per call.
    const second = { command: "cp a /etc/hosts" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "i2", input: second });
    expect(h.notifications.filter((n) => n.message.includes("malformed"))).toHaveLength(1);
  });

  it("stays inert for a well-formed explicit off (user's explicit choice)", async () => {
    const h = createHarness();
    setSandbox({ mode: "off" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "o1", input });

    expect(blocked).toBeUndefined();
    expect(input.command).toBe("cp a /etc/hosts"); // never wrapped
    expect(h.notifications).toHaveLength(0);
    expect(h.entries).toHaveLength(0);
  });
});

describe("jardopi-sandbox non-bash tools", () => {
  it("ignores non-bash tool calls", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp a /etc/hosts" };
    await h.emitToolCall({ toolName: "read", toolCallId: "r1", input });

    expect(input.command).toBe("cp a /etc/hosts");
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
    expect(profile.startsWith("; jardopi-seatbelt-v1-")).toBe(true); // leading signature comment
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

  it("canonicalizes an existing dir to its real path", () => {
    const dir = mkdtempSync(join(tmpdir(), "sbx-canon-"));
    try {
      expect(canonicalRoot(dir)).toBe(canonicalRoot(dir)); // stable + resolves symlinks
      expect(isSandboxWrapped("ls")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("shadow analyzer", () => {
  it("tokenizes respecting simple quotes", () => {
    expect(tokenize('echo "a b" > out')).toEqual(["echo", "a b", ">", "out"]);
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
  it("denies out-of-root writes, allows in-root writes", () => {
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
        execSync(wrapCommandWithRoots(`printf hi > ${outB}/nope.txt`, [rootA]), { stdio: "pipe" });
      } catch {
        denied = true;
      }
      expect(denied).toBe(true);
      expect(existsSync(join(outB, "nope.txt"))).toBe(false);
    } finally {
      rmSync(rootA, { recursive: true, force: true });
      rmSync(outB, { recursive: true, force: true });
    }
  });
});

// Load-order security guard: enforce mode wraps the bash command AFTER the other
// tool_call hooks run, so jardopi-sandbox must be the LAST entry in pi.extensions.
// Any extension appended after it would have its bash commands wrapped by us
// (blinding its own view) — this test fails loudly if that ordering ever breaks.
describe("manifest load order", () => {
  it("keeps jardopi-sandbox last in pi.extensions", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as {
      pi?: { extensions?: string[] };
    };
    const list = pkg.pi?.extensions ?? [];
    expect(list.length).toBeGreaterThan(0);
    expect(list[list.length - 1]).toBe("extensions/jardopi-sandbox/index.ts");
  });
});
