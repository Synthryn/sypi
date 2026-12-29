import type { ModelsSource } from "../../runtime/models.ts";
import type { SavedResetsConfig } from "../../config/domains/saved-resets.ts";
import type {
  AccountResets,
  ResetCredit,
  ResetsSource,
  SpendOutcome,
} from "../../runtime/resets.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

export interface ResetAccount {
  readonly accountId: string;
  /** What the person calls it: the provider and the account's name. */
  readonly label: string;
}

export async function subscriptionAccounts(
  models: Pick<ModelsSource, "providers"> | undefined,
): Promise<ResetAccount[]> {
  const listing = await models?.providers();
  if (listing === undefined) return [];
  if (!listing.ok) throw new Error(listing.reason);
  const seen = new Set<string>();
  return listing.providers.flatMap((entry) =>
    entry.accounts
      .filter((a) => a.billing === "subscription" && !seen.has(a.credentialId))
      .map((a) => {
        seen.add(a.credentialId);
        return { accountId: a.credentialId, label: `${entry.id} ${a.accountId}` };
      }),
  );
}

export interface AccountRow {
  readonly account: ResetAccount;
  readonly resets: AccountResets | undefined;
  readonly error: string | undefined;
}

export interface ResetChoice {
  readonly row: AccountRow & { readonly resets: AccountResets };
  readonly credit: ResetCredit;
}

export interface ResetsState {
  readonly status: "idle" | "loading" | "ready";
  readonly rows: readonly AccountRow[];
  /** `view`: just listed. `pick`: choosing one to spend. `confirm`: asked, not yet answered. */
  readonly mode: "view" | "pick" | "confirm" | "spending";
  readonly selected: number;
  /** The reset being confirmed, fixed when the question was asked; a reload cannot swap it. */
  readonly confirming: ResetChoice | undefined;
  /** What the last spend (or refusal) came to. */
  readonly message: string | undefined;
}

const IDLE: ResetsState = {
  status: "idle",
  rows: [],
  mode: "view",
  selected: 0,
  confirming: undefined,
  message: undefined,
};

export const OUTCOME_TEXT: Record<SpendOutcome, (ui: SavedResetsConfig) => string> = {
  reset: (ui) => ui.reset,
  already_redeemed: (ui) => ui.alreadyRedeemed,
  no_credit: (ui) => ui.noCredit,
  nothing_to_reset: (ui) => ui.nothingToReset,
};

export const reason = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The runtime names the account in its failure; the UI names it by label, so drop that prefix once. */
export function withoutResetsPrefix(accountId: string, message: string): string {
  const prefix = `saved resets for ${accountId}: `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

/** A provider's raw window id as it reads inside a line; `anyWindow` when it names none. */
export const windowText = (ui: SavedResetsConfig, window: string | null): string =>
  window === null ? ui.anyWindow : fill(ui.windowName, { window });

export const choicesOf = (rows: readonly AccountRow[]): ResetChoice[] =>
  rows.flatMap((row) =>
    row.resets === undefined
      ? []
      : row.resets.credits.map((credit) => ({
          row: row as ResetChoice["row"],
          credit,
        })),
  );

export interface ResetsModel {
  readonly state: Store<ResetsState>;
  /** Reads every account's saved resets; with the setting off it sends nothing. */
  load(): Promise<void>;
  /** `/usage reset`: reads, then offers the choices; nothing is spent. */
  startPick(): Promise<void>;
  select(delta: number): void;
  /** Moves from the picked reset to its confirmation; still nothing is sent. */
  choose(): void;
  /** Leaves the picker or the confirmation without sending anything. */
  cancel(): void;
  /** The only spend: asks the runtime to use the chosen reset, after the confirmation. */
  confirm(): Promise<void>;
  current(): ResetChoice | undefined;
}

export function createResets(deps: {
  readonly source: () => ResetsSource | undefined;
  readonly accounts: () => Promise<readonly ResetAccount[]>;
  readonly config: () => SavedResetsConfig;
}): ResetsModel {
  const state = createStore<ResetsState>(IDLE);
  const patch = (change: Partial<ResetsState>): void => state.set((s) => ({ ...s, ...change }));
  const current = (): ResetChoice | undefined => choicesOf(state.get().rows)[state.get().selected];
  const self: ResetsModel = {
    state,
    current,
    async load() {
      const source = deps.source();
      if (!deps.config().enabled || source === undefined) return;
      patch({ status: "loading" });
      let accounts: readonly ResetAccount[];
      try {
        accounts = await deps.accounts();
      } catch (error) {
        patch({ status: "ready", rows: [], message: reason(error) });
        return;
      }
      const rows = await Promise.all(
        accounts.map(async (account): Promise<AccountRow> => {
          try {
            return { account, resets: await source.list(account.accountId), error: undefined };
          } catch (error) {
            return {
              account,
              resets: undefined,
              error: withoutResetsPrefix(account.accountId, reason(error)),
            };
          }
        }),
      );
      patch({ status: "ready", rows });
    },
    async startPick() {
      const ui = deps.config();
      patch({ message: undefined, mode: "view" });
      if (!ui.enabled) return patch({ message: ui.disabled });
      await self.load();
      const { rows, message } = state.get();
      if (choicesOf(rows).length === 0) {
        // A failed listing already says why; "no credit" would hide it.
        if (message !== undefined || rows.some((row) => row.error !== undefined)) return;
        return patch({ message: fill(ui.noCredit, { account: ui.anyAccount }) });
      }
      patch({ mode: "pick", selected: 0 });
    },
    select(delta) {
      const count = choicesOf(state.get().rows).length;
      if (state.get().mode === "pick" && count > 0)
        patch({ selected: Math.min(Math.max(0, state.get().selected + delta), count - 1) });
    },
    choose() {
      if (state.get().mode === "pick" && current() !== undefined)
        patch({ mode: "confirm", confirming: current() });
    },
    cancel() {
      if (state.get().mode === "pick" || state.get().mode === "confirm")
        patch({ mode: "view", confirming: undefined });
    },
    async confirm() {
      const choice = state.get().confirming;
      const source = deps.source();
      if (state.get().mode !== "confirm" || choice === undefined || source === undefined) return;
      const ui = deps.config();
      const account = choice.row.account.label;
      const window = choice.credit.window;
      patch({ mode: "spending", confirming: undefined, message: undefined });
      let message: string;
      try {
        const outcome = await source.spend(choice.row.account.accountId, choice.credit.id);
        message = fill(
          outcome === "reset" && window === null ? ui.resetAny : OUTCOME_TEXT[outcome](ui),
          { account, window: windowText(ui, window) },
        );
      } catch (error) {
        message = fill(ui.spendFailed, {
          account,
          error: withoutResetsPrefix(choice.row.account.accountId, reason(error)),
        });
      }
      patch({ mode: "view", message });
      await self.load();
      // A failed reload must not replace what happened to the spent reset.
      patch({ message });
    },
  };
  return self;
}

export function confirmText(ui: SavedResetsConfig, choice: ResetChoice): string {
  return fill(ui.confirm, {
    account: choice.row.account.label,
    window: windowText(ui, choice.credit.window),
    count: choice.row.resets.available,
  });
}
