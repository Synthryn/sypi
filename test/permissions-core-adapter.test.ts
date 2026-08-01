import { afterEach, describe, expect, it } from "vitest";
import { PermissionAuthorityService } from "../packages/coding-agent/src/core/permission-authority-service.ts";
import { PermissionGuardStore } from "../packages/coding-agent/src/core/permission-guard-store.ts";
import type { PermissionApprovalHost } from "../packages/coding-agent/src/core/permission-approval-host.ts";
import { PermissionRulesetStore } from "../packages/coding-agent/src/core/permission-ruleset-store.ts";
import {
  runWithToolAuthority,
  ToolAuthority,
} from "../packages/coding-agent/src/core/tool-authority.ts";
import { registerPermissions } from "../extensions/sypi-permissions/index.ts";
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
    const command = harness.commands.get("permissions");
    if (command === undefined) throw new Error("expected permissions command");
    await runWithToolAuthority(authority, async () => {
      await command.handler("rearm", harness?.ctx as never);
    });
    expect(service.quarantineState()).toEqual({ tainted: false });
    expect(
      harness.entries.filter((entry) => entry.customType === "sypi.taint").at(-1)?.data,
    ).toEqual({ tainted: false });
  });
});
