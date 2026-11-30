import type {
  ModelControls,
  ModelRole,
} from "../../../../../packages/protocol/src/model-controls.ts";
import type { RoleBinding } from "../../config/domains/model-roles.ts";
import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ActionResult } from "../../actions/registry.ts";
import type {
  ModelEntry,
  ModelListing,
  ModelsSource,
  ProviderEntry,
} from "../../runtime/models.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { levelOf, takesReasoning } from "./model.ts";

export interface PickerState {
  /** Set while choosing the model of a role (Settings) instead of switching the session. */
  readonly role: ModelRole | undefined;
  readonly stage: "closed" | "models" | "destination" | "levels" | "notice";
  readonly listing: Extract<ModelListing, { ok: true }> | undefined;
  /** Providers with no account yet, offered for sign-in from the list. */
  readonly signedOut: readonly ProviderEntry[];
  /** Keys of the models chosen in this client, latest first. */
  readonly recent: readonly string[];
  /** The model being chosen: its reasoning level is asked, or its destination change confirmed. */
  readonly pending: ModelEntry | undefined;
  /** While confirming a destination change: the model the history goes to now. */
  readonly from: ModelEntry | undefined;
  /** Account name per credential, for telling two accounts of one provider apart. */
  readonly accounts: Readonly<Record<string, string>>;
  readonly notice: string | undefined;
}

const CLOSED: PickerState = {
  role: undefined,
  stage: "closed",
  listing: undefined,
  signedOut: [],
  recent: [],
  pending: undefined,
  from: undefined,
  accounts: {},
  notice: undefined,
};

export interface Picker {
  readonly state: Store<PickerState>;
  /**
   * Lists what the runtime offers and opens the picker; refuses, with the runtime's reason, when it
   * cannot be read. With a `role` the choice binds that role instead of switching the session.
   */
  open(role?: ModelRole): Promise<ActionResult>;
  close(): void;
  /**
   * A model was chosen: asks to confirm first when the history would go to another account, then
   * for a reasoning level where it takes one and that is on, else switches.
   */
  choose(key: string): Promise<void>;
  /** The disclosed destination change is accepted. */
  confirmDestination(): Promise<void>;
  /** The disclosed destination change is refused: back to the list. */
  declineDestination(): void;
  /** The reasoning choice for the pending model. */
  chooseLevel(id: string): Promise<void>;
}

/** The picker's logic over the runtime: listing, choosing, the recent models, and the switch. */
export function createPicker(deps: {
  readonly source: ModelsSource;
  readonly config: () => ModelsConfig;
  /** The session now uses `entry`. */
  readonly switched: (entry: ModelEntry, controls: ModelControls | undefined) => void;
  /** Binds a role to a model; the reason it could not be saved otherwise. */
  readonly bindRole: (role: ModelRole, binding: RoleBinding) => ActionResult;
}): Picker {
  const state = createStore<PickerState>(CLOSED);
  const patch = (next: Partial<PickerState>): void => state.set((s) => ({ ...s, ...next }));
  /** Outlives the picker being closed. */
  let recent: readonly string[] = [];

  const proceed = async (entry: ModelEntry): Promise<void> => {
    if (deps.config().askReasoning && takesReasoning(entry)) {
      patch({ stage: "levels", pending: entry, from: undefined });
      return;
    }
    await apply(entry, undefined);
  };

  const apply = async (entry: ModelEntry, controls: ModelControls | undefined): Promise<void> => {
    const result = await deps.source.select(entry, controls, deps.config().setAsDefault);
    if (!result.ok) {
      patch({ stage: "notice", pending: undefined, notice: result.reason });
      return;
    }
    recent = [entry.key, ...recent.filter((key) => key !== entry.key)].slice(0, 20);
    deps.switched(entry, controls);
    state.set({ ...CLOSED, recent });
  };

  return {
    state,
    async open(role) {
      const [listing, providers] = await Promise.all([
        deps.source.models(),
        deps.source.providers(),
      ]);
      if (!listing.ok) return { ok: false, reason: listing.reason };
      // A provider list that cannot be read only hides the sign-in entries; the models still work.
      const signedOut = providers.ok
        ? providers.providers.filter(
            (provider) => provider.accounts.length === 0 && provider.refusal === undefined,
          )
        : [];
      const accounts = Object.fromEntries(
        providers.ok
          ? providers.providers.flatMap((p) => p.accounts.map((a) => [a.credentialId, a.accountId]))
          : [],
      );
      state.set({ ...CLOSED, role, stage: "models", listing, signedOut, accounts, recent });
      return { ok: true };
    },
    close: () => state.set({ ...CLOSED, recent }),
    async choose(key) {
      const entry = state.get().listing?.models.find((model) => model.key === key);
      if (entry === undefined) return;
      const { role } = state.get();
      if (role !== undefined) {
        const refs = await deps.source.refs(entry);
        const saved = refs.ok
          ? deps.bindRole(role, {
              credential: refs.credential,
              model: refs.model,
              label: entry.name,
            })
          : refs;
        if (saved.ok) state.set({ ...CLOSED, recent });
        else patch({ stage: "notice", pending: undefined, notice: saved.reason });
        return;
      }
      const from = state
        .get()
        .listing?.models.find((model) => model.key === state.get().listing?.current);
      if (
        deps.config().confirmDestination &&
        from !== undefined &&
        from.credentialId !== entry.credentialId
      ) {
        patch({ stage: "destination", pending: entry, from });
        return;
      }
      await proceed(entry);
    },
    async confirmDestination() {
      const { pending } = state.get();
      if (pending !== undefined) await proceed(pending);
    },
    declineDestination: () => patch({ stage: "models", pending: undefined, from: undefined }),
    async chooseLevel(id) {
      const { pending } = state.get();
      if (pending === undefined) return;
      const choice = levelOf(id);
      await apply(
        pending,
        choice.kind === "effort"
          ? { effort: choice.level }
          : choice.kind === "thinking"
            ? { thinking: choice.mode }
            : undefined,
      );
    },
  };
}
