import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ProviderListing } from "./models.ts";

/** One saved rate-limit reset the provider lets an account spend. */
export interface ResetCredit {
  readonly id: string;
  readonly title: string | null;
  /** The usage window spending it clears, as the provider names it. */
  readonly window: string | null;
  readonly expiresAt: string | null;
}

export interface AccountResets {
  readonly accountId: string;
  readonly provider: string;
  readonly available: number;
  readonly credits: readonly ResetCredit[];
}

export type SpendOutcome = "reset" | "already_redeemed" | "no_credit" | "nothing_to_reset";

const OUTCOMES: readonly string[] = ["reset", "already_redeemed", "no_credit", "nothing_to_reset"];

/**
 * Saved resets through the runtime. `spend` is the only way a reset is ever used, and only the
 * confirmed dialog of /usage calls it. Both reject with the runtime's named failure.
 */
export interface ResetsSource {
  list(accountId: string): Promise<AccountResets>;
  spend(accountId: string, creditId: string): Promise<SpendOutcome>;
}

type Request = (method: string, params: ControlObject) => Promise<unknown>;

/** The credential id the runtime knows a provider account by, from the signed-in accounts. */
export async function credentialOf(
  models: { providers(): Promise<ProviderListing> },
  provider: string,
  accountId: string,
): Promise<string | undefined> {
  const listing = await models.providers();
  if (!listing.ok) throw new Error(listing.reason);
  return listing.providers
    .find((entry) => entry.id === provider)
    ?.accounts.find((a) => a.accountId === accountId)?.credentialId;
}

const object = (value: unknown, what: string): Record<string, unknown> => {
  if (typeof value !== "object" || value === null) throw new Error(`${what} is not an object`);
  return value as Record<string, unknown>;
};
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function resetsSource(request: Request): ResetsSource {
  return {
    async list(accountId) {
      const reply = object(await request("client.account.resets", { accountId }), "the reply");
      const credits = reply["credits"];
      if (typeof reply["provider"] !== "string" || !Array.isArray(credits))
        throw new Error("the saved resets reply is malformed");
      return {
        accountId,
        provider: reply["provider"],
        available: typeof reply["available"] === "number" ? reply["available"] : credits.length,
        credits: credits.map((raw): ResetCredit => {
          const credit = object(raw, "a saved reset");
          if (typeof credit["id"] !== "string") throw new Error("a saved reset has no id");
          return {
            id: credit["id"],
            title: text(credit["title"]),
            window: text(credit["window"]),
            expiresAt: text(credit["expiresAt"]),
          };
        }),
      };
    },
    async spend(accountId, creditId) {
      const reply = object(
        await request("client.account.spendReset", { accountId, creditId, confirm: true }),
        "the reply",
      );
      const outcome = reply["outcome"];
      if (typeof outcome !== "string" || !OUTCOMES.includes(outcome))
        throw new Error(`unknown spend outcome ${String(outcome)}`);
      return outcome as SpendOutcome;
    },
  };
}
