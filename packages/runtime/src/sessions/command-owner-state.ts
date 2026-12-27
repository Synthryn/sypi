import type { CommandReviewBackends } from "../commands/command-approval.ts";
import type { GrantClaim } from "../service/grants.ts";
import type { CapturedGrant, NormalizedLimits } from "./command-execution.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

/** The owner's mutable policy state; shared by reference so revocation reaches in-flight executors. */
export interface CommandOwnerState {
  readonly workspaceRoot: string;
  readonly originalsDirectory: string;
  readonly grants: readonly CapturedGrant[];
  readonly revoked: Set<string>;
  readonly active: Map<string, Set<AbortController>>;
  readonly originalClaims: Map<string, GrantClaim>;
  readonly limits: NormalizedLimits;
  readonly reviewBackends: CommandReviewBackends | undefined;
  readonly registry: string | undefined;
  /** The session's redactor for what a command printed. */
  readonly redact: ((text: string) => string) | undefined;
}

/** The state an executor runs under: an isolated child's own copy replaces the workspace root only. */
export function ownerStateFor(
  state: CommandOwnerState,
  isolatedRoot: string | undefined,
): CommandOwnerState {
  return isolatedRoot === undefined ? state : { ...state, workspaceRoot: realPath(isolatedRoot) };
}
