import type {
  ModelControls,
  ModelRole,
} from "../../../../../packages/protocol/src/model-controls.ts";
import type { RoleBinding } from "../../config/domains/model-roles.ts";
import type {
  ModelPreset,
  ModelPresets,
  ModelPresetsConfig,
} from "../../config/domains/model-presets.ts";
import type { TierControl } from "../../config/domains/model-tuning.ts";
import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ActionResult } from "../../actions/registry.ts";
import type {
  ModelEntry,
  ModelListing,
  ModelsSource,
  ProviderEntry,
} from "../../runtime/models.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { startingControls } from "../effort/model.ts";
import { isFavourite, levelOf, takesReasoning, visibleModels } from "./model.ts";
import { relisted } from "./relist.ts";
import { roleMarks } from "./role-marks.ts";
import { tuningActions, type TuningDeps } from "./picker-tuning.ts";
import { fill } from "../../text/template.ts";

export interface PickerState {
  /** Set while choosing the model of a role (Settings) instead of switching the session. */
  readonly role: ModelRole | undefined;
  readonly stage: "closed" | "loading" | "models" | "destination" | "levels" | "notice";
  /** The name of the model being switched to, while the runtime does it. */
  readonly switching: string | undefined;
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
  /** The roles each listed model is bound to, by model key. */
  readonly marks: Readonly<Record<string, readonly ModelRole[]>>;
  readonly notice: string | undefined;
  /** What the search field starts with: the argument of `/model <name>`. */
  readonly query: string;
}

const CLOSED: PickerState = {
  role: undefined,
  stage: "closed",
  switching: undefined,
  listing: undefined,
  signedOut: [],
  recent: [],
  pending: undefined,
  from: undefined,
  accounts: {},
  marks: {},
  notice: undefined,
  query: "",
};

export interface Picker {
  readonly state: Store<PickerState>;
  /**
   * Lists what the runtime offers and opens the picker; refuses, with the runtime's reason, when it
   * cannot be read. With a `role` the choice binds that role instead of switching the session.
   */
  open(role?: ModelRole, query?: string): Promise<ActionResult>;
  /** Asks again for the models of the account `credentialId` whose listing failed, and shows the answer. */
  retry(credentialId: string): Promise<void>;
  close(): void;
  /** Opens the reasoning levels of the model in use (`/effort`); refuses, with the reason, when it takes none. */
  openLevels(): Promise<ActionResult>;
  /**
   * Switches to the next (`1`) or previous (`-1`) model of the favourites, or of every model when
   * none are set, without opening the picker; confirms first when the history changes account.
   */
  cycle(step: 1 | -1): Promise<ActionResult>;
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
  /** Switches to the saved preset `name`: its model, with its effort; refuses, with the reason, when it cannot. */
  applyPreset(name: string): Promise<ActionResult>;
  /** Keeps the model and effort in use as the preset `name`. */
  savePreset(name: string): Promise<void>;
  deletePreset(name: string): void;
  /** Moves the tier `control` to its next value. */
  cycleTier(control: TierControl, current: string): Promise<void>;
  /** Moves the tier chosen for `entry` to its next value and refreshes the list. */
  cycleModelTier(entry: ModelEntry, current: string | undefined): Promise<void>;
  /** Turns the public model catalogs on (every recommended source) and lists the models again. */
  turnOnCatalogs(): Promise<ActionResult>;
  /** Hides the catalog hint for good. */
  dismissCatalogHint(): ActionResult;
  cycleEffort(current: string): ActionResult;
  readonly effortChoices: readonly { id: string; label: string }[];
  setEffort(level: string): ActionResult;
  /** Chooses the window of `tokens` for `entry` (the standard one clears the choice) and refreshes the list. */
  chooseContextWindow(entry: ModelEntry, tokens: number): Promise<void>;
}

/** The picker's logic over the runtime: listing, choosing, the recent models, and the switch. */
export function createPicker(
  deps: TuningDeps & {
    readonly source: ModelsSource;
    readonly config: () => ModelsConfig;
    /** The session now uses `entry`. */
    readonly switched: (entry: ModelEntry, controls: ModelControls | undefined) => void;
    /** Binds a role to a model; the reason it could not be saved otherwise. */
    readonly bindRole: (role: ModelRole, binding: RoleBinding) => ActionResult;
    /** The roles the person bound to a model. */
    readonly roles: () => Partial<Record<ModelRole, RoleBinding>>;
    /** Keeps the recent models between runs. */
    readonly saveRecent: (keys: readonly string[]) => void;
    /** The presets the person saved, and what is said of them. */
    readonly presets: () => ModelPresetsConfig;
    /** Keeps the presets; the reason they could not be saved otherwise. */
    readonly savePresets: (presets: ModelPresets) => ActionResult;
    /** Resolves once the runtime holds the settings saved so far; absent when nothing is pushed. */
    readonly settled?: () => Promise<void>;
  },
): Picker {
  const state = createStore<PickerState>(CLOSED);
  const patch = (next: Partial<PickerState>): void => state.set((s) => ({ ...s, ...next }));
  /** Outlives the picker being closed. */
  let recent: readonly string[] | undefined;
  const recents = (): readonly string[] => (recent ??= deps.config().recentKeys);

  const proceed = async (entry: ModelEntry): Promise<void> => {
    // A default effort the model takes settles the question; a model without that level still asks.
    const starting = startingControls(entry, deps.config());
    if (starting !== undefined) {
      await apply(entry, starting);
      return;
    }
    if (deps.config().askReasoning && takesReasoning(entry)) {
      patch({ stage: "levels", pending: entry, from: undefined });
      return;
    }
    await apply(entry, undefined);
  };

  const apply = async (entry: ModelEntry, controls: ModelControls | undefined): Promise<void> => {
    patch({ switching: entry.name });
    const result = await deps.source.select(entry, controls, deps.config().setAsDefault);
    if (!result.ok) {
      patch({ stage: "notice", pending: undefined, switching: undefined, notice: result.reason });
      return;
    }
    recent = [entry.key, ...recents().filter((key) => key !== entry.key)].slice(0, 20);
    deps.saveRecent(recent);
    deps.switched(entry, controls);
    state.set({ ...CLOSED, recent: recents() });
  };

  /** The models the roles are bound to, in the order of `order`; a role with no listed model is skipped. */
  const rolesModels = async (
    listing: Extract<ModelListing, { ok: true }>,
    order: readonly ModelRole[],
  ): Promise<ModelEntry[]> => {
    const found: ModelEntry[] = [];
    for (const role of order) {
      const binding = deps.roles()[role];
      if (binding === undefined) continue;
      for (const model of listing.models.filter((entry) => entry.name === binding.label)) {
        const refs = await deps.source.refs(model);
        if (refs.ok && refs.credential === binding.credential && refs.model === binding.model) {
          if (!found.includes(model)) found.push(model);
          break;
        }
      }
    }
    return found;
  };

  const failed = (reason: string): void =>
    patch({ stage: "notice", pending: undefined, switching: undefined, notice: reason });

  /** The runtime says which tier a request uses: asked again once it holds the new settings. */
  const refresh = async (): Promise<void> => {
    await deps.settled?.();
    const listing = await deps.source.models();
    if (listing.ok && state.get().stage === "models") patch({ listing });
  };

  const picker: Picker = {
    state,
    async open(role, query = "") {
      // The sheet is up at once with a loading line; the listing can take a while.
      state.set({ ...CLOSED, role, stage: "loading", recent: recents() });
      const [listing, providers] = await Promise.all([
        deps.source.models(),
        deps.source.providers(),
      ]);
      if (state.get().stage !== "loading") return { ok: true };
      // The sheet stays up to say why: a press on the Model button answers either way.
      if (!listing.ok) {
        failed(listing.reason);
        return { ok: true };
      }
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
      const marks = await roleMarks(deps.roles(), listing.models, deps.source);
      state.set({
        ...CLOSED,
        role,
        query,
        stage: "models",
        listing,
        signedOut,
        accounts,
        marks,
        recent: recents(),
      });
      return { ok: true };
    },
    async retry(credentialId) {
      const again = await deps.source.models(credentialId);
      const { listing, stage } = state.get();
      if (stage !== "models" || listing === undefined) return;
      if (!again.ok) return failed(again.reason);
      patch({ listing: relisted(listing, credentialId, again) });
    },
    close: () => state.set({ ...CLOSED, recent: recents() }),
    async openLevels() {
      const listing = await deps.source.models();
      if (!listing.ok) return { ok: false, reason: listing.reason };
      const entry = listing.models.find((model) => model.key === listing.current);
      if (entry === undefined) return { ok: false, reason: deps.config().noModel };
      if (!takesReasoning(entry))
        return { ok: false, reason: fill(deps.config().noReasoning, { model: entry.name }) };
      state.set({ ...CLOSED, stage: "levels", pending: entry, listing, recent: recents() });
      return { ok: true };
    },
    async cycle(step) {
      const listing = await deps.source.models();
      if (!listing.ok) return { ok: false, reason: listing.reason };
      const config = deps.config();
      const visible = visibleModels(listing, config);
      const favourites = visible.filter((model) => isFavourite(model, config));
      const roled = await rolesModels(listing, config.cycleOrder);
      const scope =
        roled.length > 0
          ? roled
          : config.cycleFavourites && favourites.length > 0
            ? favourites
            : visible;
      const at = scope.findIndex((model) => model.key === listing.current);
      const next =
        scope[
          at < 0 ? (step > 0 ? 0 : scope.length - 1) : (at + step + scope.length) % scope.length
        ];
      if (next === undefined || next.key === listing.current)
        return { ok: false, reason: config.cycleNone };
      const from = listing.models.find((model) => model.key === listing.current);
      if (
        config.confirmDestination &&
        from !== undefined &&
        from.credentialId !== next.credentialId
      ) {
        const opened = await picker.open();
        if (!opened.ok) return opened;
        await picker.choose(next.key);
        return { ok: true };
      }
      await apply(next, startingControls(next, config));
      // A refused switch shows its reason in the notice sheet.
      return state.get().stage === "notice"
        ? { ok: true }
        : { ok: true, message: fill(config.cycleNotice, { model: next.name }) };
    },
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
              effort: "",
            })
          : refs;
        if (saved.ok) state.set({ ...CLOSED, recent: recents() });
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
    async applyPreset(name) {
      const preset = deps.presets().presets[name];
      const refuse = (reason: string): ActionResult => {
        if (state.get().stage === "models") failed(reason);
        return { ok: false, reason };
      };
      if (preset === undefined) return refuse(fill(deps.presets().unknown, { name }));
      const listing = await deps.source.models();
      if (!listing.ok) return refuse(listing.reason);
      for (const model of listing.models.filter((entry) => entry.name === preset.label)) {
        const refs = await deps.source.refs(model);
        if (!refs.ok || refs.credential !== preset.credential || refs.model !== preset.model)
          continue;
        state.set({ ...CLOSED, listing, recent: recents() });
        await apply(
          model,
          preset.effort === "" ? startingControls(model, deps.config()) : { effort: preset.effort },
        );
        return state.get().stage === "notice"
          ? { ok: true }
          : { ok: true, message: `${name}: ${model.name}` };
      }
      return refuse(fill(deps.presets().unavailable, { name, model: preset.label }));
    },
    async savePreset(name) {
      const listing = await deps.source.models();
      const entry = listing.ok
        ? listing.models.find((model) => model.key === listing.current)
        : undefined;
      if (entry === undefined) return failed(deps.config().noModel);
      const refs = await deps.source.refs(entry);
      if (!refs.ok) return failed(refs.reason);
      const effort = (await deps.source.controls())?.effort ?? "";
      const preset: ModelPreset = {
        credential: refs.credential,
        model: refs.model,
        label: entry.name,
        effort,
      };
      const saved = deps.savePresets({ ...deps.presets().presets, [name]: preset });
      if (saved.ok) state.set((s) => ({ ...s }));
      else failed(saved.reason);
    },
    deletePreset(name) {
      const { [name]: _gone, ...rest } = deps.presets().presets;
      const saved = deps.savePresets(rest);
      if (saved.ok) state.set((s) => ({ ...s }));
      else failed(saved.reason);
    },
    ...tuningActions(deps, {
      failed,
      refresh,
      rerender: () => state.set((s) => ({ ...s })),
      catalogsOn: () => deps.config().catalogsOn,
    }),
  };
  return picker;
}
