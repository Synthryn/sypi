import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";

/**
 * A bounded permission to keep one turn going past the profile's `maxContinuationsPerTurn`.
 *
 * Trust model: the host never arms an allowance from a command's answer alone. A package that holds
 * the `run.continue` capability may REQUEST `{turns, tokens}` in the answer to a command the person
 * ran; the host then asks the person itself ("Allow <package> to keep working up to N turns / M
 * tokens in this session?") and arms the allowance only on Allow. Requests from the runtime's own
 * wake connection or from a command the client ran by itself are refused, and so is a request made
 * while another prompt waits or while an allowance is in use by a turn: a grant a turn is using is
 * never replaced or refilled. The package may ask for less than the ceilings, never more. The
 * allowance belongs to one session, one profile and the package that asked, and covers the first
 * message that reaches the end of a turn after it was armed. It ends when that package lets the
 * turn settle, when the person presses Stop, when another message starts, when the profile changes,
 * when its turns or tokens run out, or when a model call reports no usage. It lives in memory only,
 * so a restart never carries one. A profile limit of 0 still means no continuation at all.
 *
 * Tokens counted: every input token of each model call (cached input included) plus every output
 * token, as the provider reported them.
 */
export const ALLOWANCE_MAX_TURNS = 200;
export const ALLOWANCE_MAX_TOKENS = 50_000_000;
/** A grant nobody used within this long is dropped: the person moved on. */
export const ALLOWANCE_ARM_MS = 10 * 60_000;

export interface ContinuationRequest {
  readonly turns: number;
  readonly tokens: number;
}

interface Allowance extends ContinuationRequest {
  readonly profileId: string;
  readonly origin: string;
  readonly packageId: string;
  /** Tokens still unspent; `tokens` stays what the person allowed. */
  left: number;
  readonly armedAt: number;
  /** The message the allowance was adopted by; unset until the first turn consults it. */
  submissionId?: string;
}

interface Identity {
  readonly runtimeId: string;
  readonly historyId: string;
  readonly sessionId: string;
}
const grants = new Map<string, Allowance>();
/** Sessions with a consent prompt waiting for the person. */
const prompting = new Set<string>();
const keyOf = (identity: Identity) =>
  JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]);
const count = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** What a command's answer asks for, clamped to the host's ceilings; undefined when it asks nothing valid. */
export function parseContinuationRequest(
  output: PluginHostJson | undefined,
): ContinuationRequest | undefined {
  if (output === null || typeof output !== "object" || Array.isArray(output)) return undefined;
  const asked = (output as { readonly [key: string]: PluginHostJson })["continuation"];
  if (asked === null || typeof asked !== "object" || Array.isArray(asked)) return undefined;
  const { turns, tokens } = asked as { readonly [key: string]: PluginHostJson };
  if (!whole(turns) || !whole(tokens)) return undefined;
  return {
    turns: Math.min(turns, ALLOWANCE_MAX_TURNS),
    tokens: Math.min(tokens, ALLOWANCE_MAX_TOKENS),
  };
}

/** Whether a turn has adopted this session's allowance, so nothing may replace it. */
const inUse = (key: string): boolean => grants.get(key)?.submissionId !== undefined;

/**
 * Opens a request: refused (with the reason) while another prompt waits or a turn is using an
 * allowance; otherwise the session is marked as prompting until `end` runs.
 */
export function beginContinuationRequest(
  identity: Identity,
): { readonly end: () => void } | { readonly refused: string } {
  const key = keyOf(identity);
  if (prompting.has(key)) return { refused: "another request is still waiting for your answer" };
  if (inUse(key)) return { refused: "an allowance is already in use by this session" };
  prompting.add(key);
  return { end: () => void prompting.delete(key) };
}

/** Arms the allowance the person just allowed; false when a turn adopted another meanwhile. */
export function armContinuationAllowance(
  identity: Identity,
  profileId: string,
  from: { readonly origin: string; readonly id: string },
  request: ContinuationRequest,
  now = Date.now(),
): boolean {
  const key = keyOf(identity);
  if (inUse(key)) return false;
  grants.set(key, {
    ...request,
    left: request.tokens,
    profileId,
    origin: from.origin,
    packageId: from.id,
    armedAt: now,
  });
  return true;
}

export function revokeContinuationAllowance(identity: Identity): void {
  grants.delete(keyOf(identity));
}

/**
 * Charges one model call to the allowance. A call that reported no usage ends the allowance: what
 * cannot be counted cannot be bounded.
 */
export function debitContinuationAllowance(
  identity: Identity,
  usage: { readonly inputTokens?: number | null; readonly outputTokens?: number | null },
): "none" | "counted" | "spent" | "unreported" {
  const key = keyOf(identity);
  const grant = grants.get(key);
  if (!grant) return "none";
  const input = count(usage.inputTokens);
  const output = count(usage.outputTokens);
  if (input === undefined || output === undefined) {
    grants.delete(key);
    return "unreported";
  }
  grant.left -= input + output;
  if (grant.left <= 0) {
    grants.delete(key);
    return "spent";
  }
  return "counted";
}

/**
 * The allowance covering this message, if any. A fresh grant is adopted by the first message that
 * asks; one held by another message or profile is dropped.
 */
export function continuationAllowance(
  identity: Identity,
  profileId: string,
  submissionId: string,
  now = Date.now(),
):
  | {
      readonly turns: number;
      readonly origin: string;
      readonly packageId: string;
    }
  | undefined {
  const key = keyOf(identity);
  const grant = grants.get(key);
  if (!grant) return undefined;
  if (
    grant.profileId !== profileId ||
    (grant.submissionId ?? submissionId) !== submissionId ||
    (grant.submissionId === undefined && now - grant.armedAt > ALLOWANCE_ARM_MS)
  ) {
    grants.delete(key);
    return undefined;
  }
  grant.submissionId = submissionId;
  return grant;
}
