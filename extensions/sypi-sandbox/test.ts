/**
 * The hook half only: that each core decision is rendered correctly onto the
 * bash tool call and the user. The policy itself is asserted in the core suite.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { profilePath } from "../../core/profile.ts";
import { isSandboxWrapped, wrapWithSandbox } from "../../core/sandbox/index.ts";
import { createHarness } from "../../test/harness.ts";
import { registerSandbox } from "./index.ts";

/** Write a `personal` profile carrying an arbitrary (possibly malformed) `sandbox` field. */
function setSandbox(sandbox: unknown): void {
  writeFileSync(profilePath("personal"), `${JSON.stringify({ sandbox })}\n`);
}

function bypassLog(home: string): string {
  return join(home, "sypi", "logs", "sandbox-bypass.log");
}

const DARWIN = { platform: "darwin" as const };

describe("sypi-sandbox platform gate", () => {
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

describe("sypi-sandbox shadow mode (observe-before-enforce)", () => {
  it("reports an out-of-cwd write without blocking or modifying the command", async () => {
    const h = createHarness();
    setSandbox({ mode: "shadow" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp report.txt /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "s1", input });

    expect(blocked).toBeUndefined();
    expect(input.command).toBe("cp report.txt /etc/hosts"); // never wrapped in shadow
    expect(h.notifications[0]?.message).toContain("outside the workspace boundary");
    expect(h.entries.some((e) => e.customType === "sypi.sandbox")).toBe(true);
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

describe("sypi-sandbox enforce mode (kernel deny-default)", () => {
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

describe("sypi-sandbox YOLO bypass (re-typed per invocation, never persisted)", () => {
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

describe("sypi-sandbox malformed config (fail-closed to shadow)", () => {
  it("falls back to shadow — observes out-of-boundary writes, warns once, never blocks or wraps", async () => {
    const h = createHarness();
    setSandbox({ mode: "bogus" });
    registerSandbox(h.pi, DARWIN);

    // An out-of-boundary write is REPORTED (shadow), not ignored (off) nor blocked.
    const oob = { command: "cp report.txt /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "i1", input: oob });

    expect(blocked).toBeUndefined(); // shadow never blocks
    expect(oob.command).toBe("cp report.txt /etc/hosts"); // shadow never wraps the command
    expect(h.entries.some((e) => e.customType === "sypi.sandbox")).toBe(true); // observed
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

describe("sypi-sandbox non-bash tools", () => {
  it("ignores non-bash tool calls", async () => {
    const h = createHarness();
    setSandbox({ mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp a /etc/hosts" };
    await h.emitToolCall({ toolName: "read", toolCallId: "r1", input });

    expect(input.command).toBe("cp a /etc/hosts");
  });
});

// sypi-sandbox must be the LAST entry in pi.extensions, or a later
// extension's bash view would be wrapped by us instead of seeing it raw.
describe("manifest load order", () => {
  it("keeps sypi-sandbox last in pi.extensions", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as {
      pi?: { extensions?: string[] };
    };
    const list = pkg.pi?.extensions ?? [];
    expect(list.length).toBeGreaterThan(0);
    expect(list[list.length - 1]).toBe("extensions/sypi-sandbox/index.ts");
  });
});
