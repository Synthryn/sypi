import { afterEach, describe, expect, it } from "vitest";
import { PermissionAuthorityService } from "../packages/coding-agent/src/core/permission-authority-service.ts";
import { PermissionGuardStore } from "../packages/coding-agent/src/core/permission-guard-store.ts";
import type { PermissionApprovalHost } from "../packages/coding-agent/src/core/permission-approval-host.ts";
import { PermissionRulesetStore } from "../packages/coding-agent/src/core/permission-ruleset-store.ts";
import {
  runWithToolAuthority,
  ToolAuthority,
} from "../packages/coding-agent/src/core/tool-authority.ts";
import { registerPermissions } from "../packages/extensions/core/sypi-permissions/index.ts";
import { createHarness, type Harness } from "./harness.ts";

describe("permissions core quarantine adapter", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("uses late-bound core quarantine for result and rearm handlers", async () => {
    harness = createHarness();
    const authority = new ToolAuthority();
    await runWithToolAuthority(authority, async () => {
      await harness?.load(registerPermissions);
    });
    const approvalHost: PermissionApprovalHost = { operate: async () => ({ op: "clearLedger" }) };
    const service = new PermissionAuthorityService({
      approvalHost,
      rulesets: new PermissionRulesetStore({ directory: () => harness?.home ?? "" }),
      guards: new PermissionGuardStore({ directory: () => harness?.home ?? "" }),
      agentDir: harness.home,
    });
    authority.bindPermissionAuthorityService(service);

    await runWithToolAuthority(authority, async () => {
      await harness?.emit("tool_result", { toolName: "web", isError: false });
    });
    expect(harness.entries.filter((entry) => entry.customType === "sypi.taint")).toEqual([]);

    expect(service.armToolResult("web", false, true)).toBe(true);
    // The /permissions slash is retired; rearm lives on the core service for
    // the settings Permissions tab (session_start also resets the quarantine).
    expect(harness.commands.get("permissions")).toBeUndefined();
    await runWithToolAuthority(authority, async () => {
      expect(service.rearm()).toBe(true);
    });
    expect(service.quarantineState()).toEqual({ tainted: false });
  });

  it("does not let the registered fallback decider re-decide a core approval", async () => {
    harness = createHarness();
    harness.hasUI = false;
    const authority = new ToolAuthority();
    await runWithToolAuthority(authority, async () => {
      await harness?.load(registerPermissions);
    });
    const approvalHost: PermissionApprovalHost = {
      operate: async (operation) =>
        operation.op === "resolve"
          ? { op: "resolve", posture: "suggest", ruleset: "personal" }
          : operation.op === "autoApprove"
            ? { op: "autoApprove", allowed: false }
            : operation.op === "prompt"
              ? { op: "prompt" }
              : operation.op === "remember"
                ? { op: "remember", written: true }
                : { op: "clearLedger" },
    };
    authority.bindPermissionAuthorityService(
      new PermissionAuthorityService({
        approvalHost,
        rulesets: new PermissionRulesetStore({
          directory: () => harness?.home ?? "",
          mtimeMs: () => 1,
          readText: () => JSON.stringify({ action: "allow", tool: "bash", command: "git status" }),
        }),
        guards: new PermissionGuardStore({
          directory: () => harness?.home ?? "",
          readText: () => "{}",
        }),
        agentDir: harness.home,
      }),
    );

    await runWithToolAuthority(authority, async () => {
      await expect(harness?.authorize("bash", { command: "git status" })).resolves.toBeUndefined();
    });
  });
});
