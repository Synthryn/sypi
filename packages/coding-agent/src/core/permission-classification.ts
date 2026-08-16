import {
  canonicalCommandText,
  normalize,
  externalPathMutationHit,
  opaqueGuardHits,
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

const FAIL_CLOSED_HIT_IDS = new Set([
  "dynamic-command",
  "external-path-mutation",
  "opaque-shell",
  "unknown-directory",
]);

function isBlanketAllowFloor(hit: GuardHit): boolean {
  return hit.severity === "floor" || FAIL_CLOSED_HIT_IDS.has(hit.id);
}

function promoteToFloor(hit: GuardHit): GuardHit {
  return hit.severity === "floor" ? hit : { ...hit, severity: "floor" };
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
  const opaqueHits = input.query.command === undefined ? [] : opaqueGuardHits(input.query.command);
  const externalPathHit = externalPathMutationHit(input.query.tool, input.query.path);
  const { decision, deniedCommand } = decideCommand(input.rules, input.query, commands);
  if (decision === "deny") {
    return deniedCommand === undefined ? { decision } : { decision, deniedCommand };
  }
  if (decision === "allow") {
    const floorHits = [
      ...runGuard(commands, {}),
      ...opaqueHits,
      ...(externalPathHit === undefined ? [] : [externalPathHit]),
    ]
      .filter(isBlanketAllowFloor)
      .map(promoteToFloor);
    return { decision, floorHits };
  }
  const guardHits = [
    ...runGuard(commands, input.guardConfig),
    ...opaqueHits,
    ...(externalPathHit === undefined ? [] : [externalPathHit]),
  ];
  return { decision, guardHits };
}
