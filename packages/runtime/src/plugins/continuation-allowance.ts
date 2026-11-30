import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";

/**
 * A bounded permission to keep one turn going past the profile's `maxContinuationsPerTurn`.
 *
 * Trust model: only a command the person ran (`client.command.invoke`) can open one, because the
 * host reads the request from that command's own answer and nowhere else; a hook, observer or tool
 * has no way to ask. The package may ask for less than the ceilings, never more. The allowance
 * belongs to one session, one profile and the package that was asked, and covers the first message
 * submitted after the command. It ends when that package lets the turn settle, when the person
 * presses Stop, when another message starts, when the profile changes, or when its turns or tokens
 * run out. It lives in memory only, so a restart never carries one. A profile limit of 0 still
 * means no continuation at all.
 */
export const ALLOWANCE_MAX_TURNS = 200;
export const ALLOWANCE_MAX_TOKENS = 50_000_000;
/** A grant nobody used within this long is dropped: the person moved on. */
export const ALLOWANCE_ARM_MS = 10 * 60_000;

interface Allowance {
  readonly profileId: string;
  readonly origin: string;
  readonly packageId: string;
  readonly turns: number;
  tokens: number;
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
const keyOf = (identity: Identity) =>
  JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]);
const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** Called with a command's answer after the person ran it. Anything malformed grants nothing. */
export function grantContinuationAllowance(
  identity: Identity,
  profileId: string,
  from: { readonly origin: string; readonly id: string },
  output: PluginHostJson | undefined,
  now = Date.now(),
): void {
  if (output === null || typeof output !== "object" || Array.isArray(output)) return;
  const asked = (output as { readonly [key: string]: PluginHostJson })["continuation"];
  if (asked === null || typeof asked !== "object" || Array.isArray(asked)) return;
  const { turns, tokens } = asked as { readonly [key: string]: PluginHostJson };
  if (!whole(turns) || !whole(tokens)) return;
  grants.set(keyOf(identity), {
    profileId,
    origin: from.origin,
    packageId: from.id,
    turns: Math.min(turns, ALLOWANCE_MAX_TURNS),
    tokens: Math.min(tokens, ALLOWANCE_MAX_TOKENS),
    armedAt: now,
  });
}

export function revokeContinuationAllowance(identity: Identity): void {
  grants.delete(keyOf(identity));
}

/** Spend counts against the allowance; an empty one ends. */
export function debitContinuationAllowance(identity: Identity, tokens: number): void {
  const key = keyOf(identity);
  const grant = grants.get(key);
  if (!grant || !Number.isFinite(tokens)) return;
  grant.tokens -= Math.max(0, tokens);
  if (grant.tokens <= 0) grants.delete(key);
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
