/**
 * The hook half only: that each core decision is rendered correctly onto the
 * bash tool call and the user. The policy itself is asserted in the core suite.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isSandboxWrapped, wrapWithSandbox } from "@synthryn/sypi-coding-agent/extension-api";
import { createHarness } from "../../../../test/harness.ts";
import { registerSandbox } from "./index.ts";

/** Write the default `trusted` profile carrying an arbitrary (possibly malformed) `sandbox` field. */
function setSandbox(home: string, sandbox: unknown): void {
  const profiles = join(home, "profiles");
  mkdirSync(profiles, { recursive: true });
  writeFileSync(join(profiles, "trusted.json"), `${JSON.stringify({ sandbox })}\n`);
}

function bypassLog(home: string): string {
  return join(home, "logs", "sandbox-bypass.log");
}

const DARWIN = {
  platform: "darwin" as const,
  probes: { seatbelt: () => ({ enforcement: "full" as const }) },
  rootOptions: {
    platform: "darwin" as const,
    tempRoots: ["/var/sypi-test-temp"],
    realpath: (path: string) => path,
  },
};

describe("sypi-sandbox platform gate", () => {
  it("blocks confined execution on Linux and Windows instead of passing it through", async () => {
    for (const platform of ["linux", "win32"] as const) {
      const h = createHarness();
      setSandbox(h.home, { mode: "enforce" });
      registerSandbox(h.pi, {
        platform,
        probes: {
          seatbelt: () => {
            throw new Error("unsupported platforms must not probe seatbelt");
          },
        },
      });

      const input = { command: "cp a /etc/hosts" };
      const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: platform, input });

      expect(blocked?.block, platform).toBe(true);
      expect(blocked?.reason, platform).toContain("SANDBOX_UNAVAILABLE");
      expect(blocked?.reason, platform).toContain("not run unconfined");
      expect(input.command, platform).toBe("cp a /etc/hosts");
    }
  });

  it("blocks a partial macOS probe as insufficient for enforce mode", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "enforce" });
    registerSandbox(h.pi, {
      ...DARWIN,
      probes: {
        seatbelt: () => ({ enforcement: "partial", detail: "test boundary gap" }),
      },
    });

    const input = { command: "ls" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "partial", input });

    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("partial");
    expect(input.command).toBe("ls");
  });

  it("does not probe a backend for shadow mode", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "shadow" });
    registerSandbox(h.pi, {
      ...DARWIN,
      probes: {
        seatbelt: () => {
          throw new Error("shadow mode must not probe a confinement backend");
        },
      },
    });

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "shadow", input });

    expect(blocked).toBeUndefined();
    expect(h.entries.some((entry) => entry.customType === "sypi.sandbox")).toBe(true);
  });
});

describe("sypi-sandbox shadow mode (observe-before-enforce)", () => {
  it("reports an out-of-cwd write without blocking or modifying the command", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "shadow" });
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
    setSandbox(h.home, { mode: "shadow" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "echo hi > out.txt" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "s2", input });

    expect(h.notifications).toHaveLength(0);
    expect(input.command).toBe("echo hi > out.txt");
  });

  it("with approval never, does not prompt (overnight-safe default)", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "shadow" }); // approval defaults to never
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "s3", input });

    expect(blocked).toBeUndefined(); // reported, never blocked
  });

  it("with approval on-request, a human block stops the command", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "shadow", approval: "on-request" });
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
    setSandbox(h.home, { mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "ls -la" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "e1", input });

    expect(isSandboxWrapped(input.command)).toBe(true);
    expect(input.command).toContain("/bin/sh -c");
  });

  it("caches one functional probe verdict for the extension lifetime", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "enforce" });
    let probes = 0;
    registerSandbox(h.pi, {
      ...DARWIN,
      probes: {
        seatbelt: () => {
          probes += 1;
          return { enforcement: "full" };
        },
      },
    });

    await h.emitToolCall({ toolName: "bash", toolCallId: "probe-1", input: { command: "ls" } });
    await h.emitToolCall({ toolName: "bash", toolCallId: "probe-2", input: { command: "pwd" } });

    expect(probes).toBe(1);
  });

  it("does not double-wrap an already-wrapped command", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    const already = wrapWithSandbox("ls", h.cwd, [], DARWIN.rootOptions);
    const input = { command: already };
    await h.emitToolCall({ toolName: "bash", toolCallId: "e2", input });

    expect(input.command).toBe(already);
  });

  it("wraps silently with no UI (overnight, never bogs the run with prompts)", async () => {
    const h = createHarness();
    h.hasUI = false;
    setSandbox(h.home, { mode: "enforce", approval: "untrusted" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "e3", input });

    expect(blocked).toBeUndefined();
    expect(isSandboxWrapped(input.command)).toBe(true);
  });

  it("escalates to run-unsandboxed once when the human approves (logged)", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "enforce", approval: "untrusted" });
    registerSandbox(h.pi, DARWIN);
    h.queueSelect("run outside sandbox once");

    const input = { command: "cp a /etc/hosts" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "e4", input });

    expect(input.command).toBe("cp a /etc/hosts"); // ran raw, not wrapped
    expect(readFileSync(bypassLog(h.home), "utf8")).toContain("cp a /etc/hosts");
  });

  it("blocks when the human declines the escalation", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "enforce", approval: "untrusted" });
    registerSandbox(h.pi, DARWIN);
    h.queueSelect("block");

    const input = { command: "cp a /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "e5", input });

    expect(blocked?.block).toBe(true);
  });

  it("blocks when canonical workspace and temporary roots overlap", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "enforce" });
    registerSandbox(h.pi, {
      ...DARWIN,
      rootOptions: {
        platform: "darwin",
        tempRoots: ["/spelled/temp"],
        realpath: (path) => {
          if (path === h.cwd) return "/canonical/temp/workspace";
          if (path === "/spelled/temp") return "/canonical/temp";
          return path;
        },
      },
    });

    const input = { command: "ls" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "overlap", input });

    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("SANDBOX_ROOT_OVERLAP");
    expect(input.command).toBe("ls");
  });
});

describe("sypi-sandbox YOLO bypass (re-typed per invocation, never persisted)", () => {
  it("strips the prefix, runs unsandboxed, logs it — and does not persist", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "enforce" });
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
    expect(
      readFileSync(join(h.home, "profiles", "trusted.json"), "utf8").toLowerCase(),
    ).not.toContain("yolo");
  });
});

describe("sypi-sandbox malformed config (fail-closed)", () => {
  it("blocks commands and warns once until the configuration is repaired", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "bogus" });
    registerSandbox(h.pi, DARWIN);

    // An out-of-boundary write is blocked while the intended policy is unknown.
    const oob = { command: "cp report.txt /etc/hosts" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "i1", input: oob });

    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toBe(
      "sypi-sandbox: profile sandbox config malformed; command not run; " +
        "repair the sandbox mode, approval, or trusted folders and retry",
    );
    expect(oob.command).toBe("cp report.txt /etc/hosts");
    expect(h.entries.some((e) => e.customType === "sypi.sandbox")).toBe(false);
    const malformed = h.notifications.filter((n) => n.message.includes("malformed"));
    expect(malformed).toHaveLength(1); // warned once
    expect(malformed[0]?.message).toContain("blocked");

    // The malformed warning fires once, not per call.
    const second = { command: "cp a /etc/hosts" };
    const secondBlocked = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "i2",
      input: second,
    });
    expect(secondBlocked?.block).toBe(true);
    expect(h.notifications.filter((n) => n.message.includes("malformed"))).toHaveLength(1);
  });

  it("stays inert for a well-formed explicit off (user's explicit choice)", async () => {
    const h = createHarness();
    setSandbox(h.home, { mode: "off" });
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
    setSandbox(h.home, { mode: "enforce" });
    registerSandbox(h.pi, DARWIN);

    const input = { command: "cp a /etc/hosts" };
    await h.emitToolCall({ toolName: "read", toolCallId: "r1", input });

    expect(input.command).toBe("cp a /etc/hosts");
  });
});
