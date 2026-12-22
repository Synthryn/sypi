import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import type { ResetCredit, ResetsSource } from "../../runtime/resets.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../../text/template.ts";
import type { SavedResetsConfig } from "../../config/domains/saved-resets.ts";
import {
  OUTCOME_TEXT,
  reason,
  windowText,
  withoutResetsPrefix,
  type ResetAccount,
} from "./resets-model.ts";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const SWEEP_MS = 30 * MINUTE;

const expiry = (credit: ResetCredit): number =>
  credit.expiresAt === null ? Number.POSITIVE_INFINITY : Date.parse(credit.expiresAt);

const creditKey = (accountId: string, creditId: string): string => `${accountId}\u0000${creditId}`;

/**
 * The credit an automatic spend uses: one for the blocked window if there is one, and among those
 * the one that expires first, so the reset about to be lost goes before the one that keeps.
 */
export function pickCredit(
  credits: readonly ResetCredit[],
  window: string,
): ResetCredit | undefined {
  const byExpiry = credits.toSorted(
    (a, b) => Number(expiry(a) > expiry(b)) - Number(expiry(a) < expiry(b)),
  );
  return byExpiry.find((credit) => credit.window === window) ?? byExpiry[0];
}

/**
 * The opt-in automatic side of saved resets. Everything here is off until its setting is changed,
 * and all of it needs `usage.savedResets`:
 *
 * - a pause that has lasted `autoSpendAfterMinutes` spends one reset of that account, keeping
 *   `keepInReserve` of them, once per pause;
 * - with `salvageExpiring`, a reset expiring within `spendBeforeExpiryHours` is spent, reserve
 *   or not, since it is lost otherwise;
 * - with `notifyBeforeExpiry`, a reset expiring within `expiryNoticeHours` is announced once.
 *
 * A pause is only attempted once, so a failed spend is reported and not retried every minute.
 */
export function followAutoResets(deps: {
  readonly pauses: Store<readonly SubscriptionPauseView[]>;
  readonly resets: () => ResetsSource | undefined;
  readonly accounts: () => Promise<readonly ResetAccount[]>;
  readonly credential: (provider: string, accountId: string) => Promise<string | undefined>;
  readonly config: () => SavedResetsConfig;
  readonly client: ClientStore;
  readonly now?: () => number;
  readonly intervalMs?: number;
}): { readonly tick: () => Promise<void>; readonly stop: () => void } {
  const now = deps.now ?? Date.now;
  const attempted = new Set<string>();
  // Credits a spend was tried on: a failed request may still have used one, so none is tried twice.
  const spent = new Set<string>();
  const announced = new Set<string>();
  let lastSweep = Number.NEGATIVE_INFINITY;
  let busy = false;

  const spend = async (
    source: ResetsSource,
    account: ResetAccount,
    credit: ResetCredit,
  ): Promise<void> => {
    spent.add(creditKey(account.accountId, credit.id));
    const ui = deps.config();
    let line: string;
    try {
      const outcome = await source.spend(account.accountId, credit.id);
      line = fill(
        outcome === "reset" && credit.window === null ? ui.resetAny : OUTCOME_TEXT[outcome](ui),
        { account: account.label, window: windowText(ui, credit.window) },
      );
    } catch (error) {
      line = fill(ui.spendFailed, {
        account: account.label,
        error: withoutResetsPrefix(account.accountId, reason(error)),
      });
      postNotice(deps.client, line);
      return;
    }
    postNotice(deps.client, fill(ui.autoSpent, { outcome: line }));
  };

  const blocked = async (source: ResetsSource, view: SubscriptionPauseView): Promise<void> => {
    const ui = deps.config();
    const label = `${view.provider} ${view.accountId}`;
    let credential: string | undefined;
    try {
      credential = await deps.credential(view.provider, view.accountId);
      if (credential === undefined) throw new Error("no signed-in account matches");
      const listed = await source.list(credential);
      const spendable = listed.available - ui.keepInReserve;
      if (listed.credits.length === 0) return;
      if (spendable <= 0) {
        postNotice(deps.client, fill(ui.reserve, { account: label, count: listed.available }));
        return;
      }
      const accountId = credential;
      const unused = listed.credits.filter((c) => !spent.has(creditKey(accountId, c.id)));
      const credit = pickCredit(unused, view.window);
      if (credit !== undefined) await spend(source, { accountId, label }, credit);
    } catch (error) {
      const message = reason(error);
      postNotice(
        deps.client,
        fill(ui.error, {
          account: label,
          error: credential === undefined ? message : withoutResetsPrefix(credential, message),
        }),
      );
    }
  };

  const sweep = async (source: ResetsSource): Promise<void> => {
    const ui = deps.config();
    if (!ui.notifyBeforeExpiry && !ui.salvageExpiring) return;
    let accounts: readonly ResetAccount[];
    try {
      accounts = await deps.accounts();
    } catch {
      return; // the accounts could not be listed; the next sweep tries again
    }
    for (const account of accounts) {
      let credits: readonly ResetCredit[];
      try {
        credits = (await source.list(account.accountId)).credits;
      } catch (error) {
        postNotice(
          deps.client,
          fill(ui.error, {
            account: account.label,
            error: withoutResetsPrefix(account.accountId, reason(error)),
          }),
        );
        continue;
      }
      for (const credit of credits) {
        const left = (expiry(credit) - now()) / HOUR;
        const key = creditKey(account.accountId, credit.id);
        if (!(left > 0) || spent.has(key)) continue;
        if (ui.salvageExpiring && left <= ui.spendBeforeExpiryHours) {
          await spend(source, account, credit);
        } else if (ui.notifyBeforeExpiry && left <= ui.expiryNoticeHours && !announced.has(key)) {
          announced.add(key);
          postNotice(
            deps.client,
            fill(ui.expiring, {
              account: account.label,
              window: windowText(ui, credit.window),
              hours: Math.max(1, Math.round(left)),
            }),
          );
        }
      }
    }
  };

  const tick = async (): Promise<void> => {
    const ui = deps.config();
    const source = deps.resets();
    if (busy || source === undefined || !ui.enabled) return;
    busy = true;
    try {
      const views = deps.pauses.get();
      const live = new Set(views.map((view) => view.key));
      for (const key of attempted) if (!live.has(key)) attempted.delete(key);
      if (ui.autoSpendAfterMinutes > 0) {
        for (const view of views) {
          const since = now() - Date.parse(view.pausedAt);
          if (attempted.has(view.key) || !(since >= ui.autoSpendAfterMinutes * MINUTE)) continue;
          attempted.add(view.key);
          await blocked(source, view);
        }
      }
      if (now() - lastSweep >= SWEEP_MS) {
        lastSweep = now();
        await sweep(source);
      }
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => void tick(), deps.intervalMs ?? MINUTE);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}
