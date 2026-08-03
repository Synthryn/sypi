/** Session-owned quarantine lifecycle, separate until full policy migration. */
import { normalize, type GuardConfig } from "./permission-command-guard.ts";
import { classifyPermission } from "./permission-classification.ts";
import { loadLearnedDenies, recordDenial } from "./permission-learned.ts";
import { SessionQuarantine } from "./permission-quarantine.ts";
import type { QuarantineState } from "./permission-quarantine.ts";
import type { PermissionQuery, PermissionRule } from "./permission-rules.ts";
import type { PermissionApprovalHost } from "./permission-approval-host.ts";
import type { PermissionGuardStore } from "./permission-guard-store.ts";
import type { PermissionRulesetStore } from "./permission-ruleset-store.ts";
import type { AuthorityRequest, AuthorityVerdict } from "./tool-authority.ts";

export interface PermissionAuthorityServiceOptions {
  readonly approvalHost: PermissionApprovalHost;
  readonly rulesets: PermissionRulesetStore;
  readonly guards: PermissionGuardStore;
  readonly agentDir: string;
}

function queryFromRequest(request: AuthorityRequest): PermissionQuery {
  const query: PermissionQuery = { tool: request.tool };
  const command = request.args["command"];
  if (typeof command === "string") query.command = command;
  const path = request.args["path"] ?? request.args["file"] ?? request.args["filePath"];
  if (typeof path === "string") query.path = path;
  return query;
}

const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "glob", "ls"]);

function describeQuery(query: PermissionQuery): string {
  if (query.command !== undefined) return `\`${query.command}\``;
  if (query.path !== undefined) return `\`${query.path}\``;
  return `the \`${query.tool}\` tool call`;
}

function ruleFor(query: PermissionQuery, action: PermissionRule["action"]): PermissionRule {
  const rule: PermissionRule = { action, tool: query.tool };
  if (query.command !== undefined) return { ...rule, command: query.command };
  if (query.path !== undefined) return { ...rule, path: query.path };
  return rule;
}

function policyFailure(error: unknown): AuthorityVerdict {
  const detail = error instanceof Error ? error.message : "permission policy is unavailable";
  return {
    outcome: "reject",
    gate: "correctness",
    reason: `sypi permissions: ${detail}`,
    remedy: "fix or remove the malformed permission policy, then retry",
  };
}

/** Package-owned state for quarantine decisions and post-result tainting. */
export class PermissionAuthorityService {
  readonly #quarantine = new SessionQuarantine();
  readonly #options: PermissionAuthorityServiceOptions;

  constructor(options: PermissionAuthorityServiceOptions) {
    this.#options = options;
  }

  dependencies(): PermissionAuthorityServiceOptions {
    return this.#options;
  }

  async decide(
    request: AuthorityRequest,
    approvalHost: PermissionApprovalHost = this.#options.approvalHost,
  ): Promise<AuthorityVerdict> {
    const query = queryFromRequest(request);
    const commands = query.command === undefined ? [] : normalize(query.command);
    const quarantineReason = this.#quarantine.highRiskReason(query, commands);
    if (quarantineReason !== undefined) {
      return { outcome: "reject", gate: "security", reason: quarantineReason };
    }

    let ruleset: string;
    let rules: PermissionRule[];
    let guardConfig: GuardConfig;
    try {
      const resolved = await approvalHost.operate({
        op: "resolve",
        cwd: request.cwd,
        projectTrusted: request.projectTrusted === true,
      });
      if (resolved.op !== "resolve")
        throw new Error("permission host returned an invalid policy resolution");
      ruleset = resolved.ruleset;
      rules = this.#options.rulesets.load(ruleset);
      guardConfig = this.#options.guards.load(ruleset);
    } catch (error) {
      return policyFailure(error);
    }

    try {
      const learned = loadLearnedDenies(ruleset, this.#options.agentDir);
      if (classifyPermission({ rules: learned, query, guardConfig: {} }).decision === "deny") {
        return {
          outcome: "reject",
          gate: "security",
          reason: `Denied by learned permission policy: ${describeQuery(query)}. Do not retry or work around it.`,
        };
      }
    } catch (error) {
      return policyFailure(error);
    }

    const classification = classifyPermission({ rules, query, guardConfig });
    if (classification.decision === "deny") {
      const segment =
        classification.deniedCommand === undefined
          ? ""
          : ` Rejected segment: \`${classification.deniedCommand}\`.`;
      return {
        outcome: "reject",
        gate: "security",
        reason:
          `Denied by the user's "${ruleset}" approval policy: ${describeQuery(query)}.${segment}` +
          " This is a deliberate user rule; do not retry, rephrase, or work around it.",
      };
    }
    if (classification.decision === "allow") {
      const floor = classification.floorHits[0];
      if (floor !== undefined) {
        return {
          outcome: "reject",
          gate: "security",
          reason: `Blocked by mandatory command safety floor: ${floor.reason}`,
        };
      }
      return { outcome: "allow" };
    }

    const hits = classification.guardHits;
    try {
      const auto = await approvalHost.operate({
        op: "autoApprove",
        cwd: request.cwd,
        query,
        commands,
      });
      if (auto.op === "autoApprove" && auto.allowed && hits.length === 0)
        return { outcome: "allow" };
    } catch (error) {
      return policyFailure(error);
    }

    if (hits.length === 0 && READ_ONLY_TOOLS.has(query.tool)) return { outcome: "allow" };
    const title =
      hits.length === 0
        ? `Allow ${describeQuery(query)}?`
        : `DANGEROUS - ${hits.map((hit) => hit.reason).join("; ")}. Allow ${describeQuery(query)}?`;
    try {
      const prompted = await approvalHost.operate({
        op: "prompt",
        title,
        query,
        options: ["allow once", "deny once", "always allow", "always deny"],
      });
      if (prompted.op !== "prompt")
        throw new Error("permission host returned an invalid prompt response");
      if (prompted.choice === "allow once") return { outcome: "allow" };
      if (prompted.choice === "always allow" || prompted.choice === "always deny") {
        const remembered = await approvalHost.operate({
          op: "remember",
          ruleset,
          rule: ruleFor(query, prompted.choice === "always allow" ? "allow" : "deny"),
        });
        if (remembered.op !== "remember" || !remembered.written) {
          return policyFailure(new Error("permission policy could not persist the selected rule"));
        }
        if (prompted.choice === "always allow") {
          await approvalHost.operate({ op: "clearLedger", reason: "the user added an allow rule" });
          return { outcome: "allow" };
        }
        return {
          outcome: "reject",
          gate: "security",
          transient: true,
          reason: "denied and remembered",
        };
      }
      if (prompted.choice === "deny once") {
        const recorded = recordDenial(ruleset, query, this.#options.agentDir);
        return recorded.learned
          ? {
              outcome: "reject",
              gate: "security",
              reason: `Denied by learned permission policy: ${describeQuery(query)}. Do not retry or work around it.`,
            }
          : {
              outcome: "reject",
              gate: "security",
              transient: true,
              reason: hits[0] === undefined ? "denied" : `denied: ${hits[0].reason}`,
            };
      }
      return {
        outcome: "reject",
        gate: "security",
        transient: true,
        reason: `sypi approvals: ${describeQuery(query)} was not approved`,
        remedy: "ask the user to approve it when prompted, or add an allow rule",
      };
    } catch (error) {
      return policyFailure(error);
    }
  }

  armToolResult(tool: string, isError: boolean, projectTrusted: boolean): boolean {
    return this.#quarantine.arm(tool, isError, { projectTrusted });
  }

  rearm(): boolean {
    return this.#quarantine.rearm();
  }

  quarantineState(): QuarantineState {
    return this.#quarantine.state;
  }

  resetSession(): void {
    this.#quarantine.reset();
  }
}
