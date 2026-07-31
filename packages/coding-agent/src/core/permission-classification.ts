import {
  canonicalCommandText,
  normalize,
  runGuard,
  type GuardConfig,
  type GuardHit,
  type SimpleCommand,
} from "./permission-command-guard.ts";
import {
  evaluate,
  type PermissionDecision,
  type PermissionQuery,
  type PermissionRule,
} from "./permission-rules.ts";

export interface PermissionClassificationInput {
  readonly rules: readonly PermissionRule[];
  readonly query: PermissionQuery;
  readonly guardConfig: GuardConfig;
}

export type PermissionClassification =
  | {
      readonly decision: "deny";
      readonly deniedCommand?: string;
    }
  | {
      readonly decision: "allow";
      readonly floorHits: readonly GuardHit[];
    }
  | {
      readonly decision: "ask";
      readonly guardHits: readonly GuardHit[];
    };

interface CommandDecision {
  readonly decision: PermissionDecision;
  readonly deniedCommand?: string;
}

function decideCommand(
  rules: readonly PermissionRule[],
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
): CommandDecision {
  const raw = evaluate(rules, query);
  const segments = commands.filter((command) => command.argv.length > 0);
  const decisions = segments.map((command) =>
    evaluate(rules, { tool: query.tool, command: canonicalCommandText(command) }),
  );
  if (raw === "deny") return { decision: "deny" };
  const deniedAt = decisions.indexOf("deny");
  if (deniedAt !== -1) {
    const command = segments[deniedAt];
    return command === undefined
      ? { decision: "deny" }
      : { decision: "deny", deniedCommand: command.text };
  }
  if (segments.length <= 1) {
    if (raw === "allow" || decisions[0] === "allow") return { decision: "allow" };
    return { decision: "ask" };
  }
  if (decisions.every((decision) => decision === "allow")) return { decision: "allow" };
  return { decision: "ask" };
}

/** Classify a permission request without loading state or deciding its prompt outcome. */
export function classifyPermission(input: PermissionClassificationInput): PermissionClassification {
  const commands = input.query.command === undefined ? [] : normalize(input.query.command);
  const { decision, deniedCommand } = decideCommand(input.rules, input.query, commands);
  if (decision === "deny") {
    return deniedCommand === undefined ? { decision } : { decision, deniedCommand };
  }
  if (decision === "allow") {
    const floorHits = runGuard(commands, {}).filter((hit) => hit.severity === "floor");
    return { decision, floorHits };
  }
  const guardHits = runGuard(commands, input.guardConfig);
  return { decision, guardHits };
}
