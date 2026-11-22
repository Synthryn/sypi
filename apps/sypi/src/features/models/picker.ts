import type { ModelControls } from "../../../../../packages/protocol/src/model-controls.ts";
import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ActionResult } from "../../actions/registry.ts";
import type {
  ModelEntry,
  ModelListing,
  ModelsSource,
  ProviderEntry,
} from "../../runtime/models.ts";
import { createStore, type Store } from "../../state/store.ts";
import { levelOf, takesReasoning } from "./model.ts";

export interface PickerState {
  readonly stage: "closed" | "models" | "levels" | "notice";
  readonly listing: Extract<ModelListing, { ok: true }> | undefined;
  /** Providers with no account yet, offered for sign-in from the list. */
  readonly signedOut: readonly ProviderEntry[];
  /** Keys of the models chosen in this client, latest first. */
  readonly recent: readonly string[];
  /** The model whose reasoning level is being chosen. */
  readonly pending: ModelEntry | undefined;
  readonly notice: string | undefined;
}

const CLOSED: PickerState = {
  stage: "closed",
  listing: undefined,
  signedOut: [],
  recent: [],
  pending: undefined,
  notice: undefined,
};

export interface Picker {
  readonly state: Store<PickerState>;
  /** Lists what the runtime offers and opens the picker; refuses, with the runtime's reason, when it cannot be read. */
  open(): Promise<ActionResult>;
  close(): void;
  /** A model was chosen: asks for a reasoning level where it takes one and that is on, else switches. */
  choose(key: string): Promise<void>;
  /** The reasoning choice for the pending model. */
  chooseLevel(id: string): Promise<void>;
}

/** The picker's logic over the runtime: listing, choosing, the recent models, and the switch. */
export function createPicker(deps: {
  readonly source: ModelsSource;
  readonly config: () => ModelsConfig;
  /** The session now uses `entry`. */
  readonly switched: (entry: ModelEntry) => void;
}): Picker {
  const state = createStore<PickerState>(CLOSED);
  const patch = (next: Partial<PickerState>): void => state.set((s) => ({ ...s, ...next }));
  /** Outlives the picker being closed. */
  let recent: readonly string[] = [];

  const apply = async (entry: ModelEntry, controls: ModelControls | undefined): Promise<void> => {
    const result = await deps.source.select(entry, controls, deps.config().setAsDefault);
    if (!result.ok) {
      patch({ stage: "notice", pending: undefined, notice: result.reason });
      return;
    }
    recent = [entry.key, ...recent.filter((key) => key !== entry.key)].slice(0, 20);
    deps.switched(entry);
    state.set({ ...CLOSED, recent });
  };

  return {
    state,
    async open() {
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
      state.set({ ...CLOSED, stage: "models", listing, signedOut, recent });
      return { ok: true };
    },
    close: () => state.set({ ...CLOSED, recent }),
    async choose(key) {
      const entry = state.get().listing?.models.find((model) => model.key === key);
      if (entry === undefined) return;
      if (deps.config().askReasoning && takesReasoning(entry)) {
        patch({ stage: "levels", pending: entry });
        return;
      }
      await apply(entry, undefined);
    },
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
