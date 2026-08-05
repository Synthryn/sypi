import { describe, expect, it } from "vitest";
import {
  evaluate as barrelEvaluate,
  inspectCommand as barrelInspectCommand,
  normalize as barrelNormalize,
  ruleMatches as barrelRuleMatches,
} from "@synthryn/sypi-coding-agent";
import { classifyPermission } from "../src/core/permission-classification.ts";
import { inspectCommand, normalize } from "../src/core/permission-command-guard.ts";
import { evaluate, ruleMatches, type PermissionRule } from "../src/core/permission-rules.ts";

describe("core permission policy ownership", () => {
  it("keeps the public package seam on the core implementation", () => {
    expect(barrelEvaluate).toBe(evaluate);
    expect(barrelRuleMatches).toBe(ruleMatches);

    const rules: PermissionRule[] = [
      { action: "deny", tool: "bash", command: "git push" },
      { action: "allow", path: "**/*.ts" },
    ];
    expect(evaluate(rules, { tool: "bash", command: "git push origin main" })).toBe("deny");
    expect(evaluate(rules, { tool: "read", path: "src/core/index.ts" })).toBe("allow");
    expect(evaluate(rules, { tool: "read", path: "README.md" })).toBe("ask");
  });

  it("exposes the extension guard through the package seam", () => {
    expect(barrelInspectCommand).toBe(inspectCommand);
    expect(barrelNormalize).toBe(normalize);
    expect(inspectCommand("rm -rf /", {}).map((hit) => hit.id)).toContain("rm-recursive-force");
    expect(inspectCommand("rm -rf ./dist", {})).toEqual([]);
  });

  it("evaluates typed rules with first-match semantics", () => {
    const rules: PermissionRule[] = [
      { action: "deny", tool: "bash", command: "git push" },
      { action: "allow", path: "**/*.ts" },
    ];
    expect(evaluate(rules, { tool: "bash", command: "git push origin main" })).toBe("deny");
    expect(evaluate(rules, { tool: "read", path: "src/core/index.ts" })).toBe("allow");
    expect(evaluate(rules, { tool: "read", path: "README.md" })).toBe("ask");
  });

  it("keeps semantic command inspection pure and typed", () => {
    expect(inspectCommand("rm -rf /", {}).map((hit) => hit.id)).toContain("rm-recursive-force");
    expect(inspectCommand("rm -rf ./dist", {})).toEqual([]);
    expect(normalize("echo ok && git push")).toHaveLength(2);
    expect(
      ruleMatches(
        { action: "allow", command: "git push" },
        {
          tool: "bash",
          command: "git push origin main",
        },
      ),
    ).toBe(true);
  });

  it("keeps an explicit deny as the policy owner's result", () => {
    const result = classifyPermission({
      rules: [{ action: "deny", tool: "bash", command: "rm -rf /" }],
      query: { tool: "bash", command: "rm -rf /" },
      guardConfig: { custom: [{ id: "danger", pattern: "rm -rf /" }] },
    });

    expect(result).toEqual({ decision: "deny" });
  });

  it("checks every built-in floor with an empty config after allow", () => {
    const result = classifyPermission({
      rules: [{ action: "allow", tool: "bash", command: "rm -rf /" }],
      query: { tool: "bash", command: "rm -rf /" },
      guardConfig: { disabled: ["rm-recursive-force"], custom: [{ id: "danger", pattern: "*" }] },
    });

    expect(result.decision).toBe("allow");
    if (result.decision !== "allow") throw new Error("expected allow classification");
    expect(result.floorHits.map((hit) => hit.id)).toEqual(["rm-recursive-force"]);
  });

  it("returns configured ask hits without turning ask into rejection", () => {
    const result = classifyPermission({
      rules: [],
      query: { tool: "bash", command: "rm -rf /" },
      guardConfig: {
        disabled: ["rm-recursive-force"],
        custom: [{ id: "rm-policy", pattern: "rm -rf /" }],
      },
    });

    expect(result.decision).toBe("ask");
    if (result.decision !== "ask") throw new Error("expected ask classification");
    expect(result.guardHits).toEqual([
      {
        id: "rm-policy",
        reason: 'matches guarded pattern "rm -rf /"',
        command: "rm -rf /",
        severity: "floor",
      },
    ]);
  });

  it("requires every chained command segment to be allowed", () => {
    const result = classifyPermission({
      rules: [{ action: "allow", tool: "bash", command: "git push*" }],
      query: { tool: "bash", command: "echo ok && git push origin main" },
      guardConfig: {},
    });

    expect(result).toEqual({ decision: "ask", guardHits: [] });
  });
});
