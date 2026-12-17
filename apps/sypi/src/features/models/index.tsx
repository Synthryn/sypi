import {
  MODEL_ROLES,
  type ModelRole,
} from "../../../../../packages/protocol/src/model-controls.ts";
import type { RoleBinding } from "../../config/domains/model-roles.ts";
import type { ModelPresets } from "../../config/domains/model-presets.ts";
import type { TierControl } from "../../config/domains/model-tuning.ts";
import type { ModelSource } from "../../../../../packages/runtime/src/providers/_catalogs/types.ts";
import type { ActionResult } from "../../actions/registry.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import { showEffort } from "../effort/status.ts";
import type { Feature } from "../feature.ts";
import { createLogin } from "./login.ts";
import { LoginView } from "./login-view.tsx";
import { createPicker } from "./picker.ts";
import { PickerView } from "./picker-view.tsx";
import { describeLocalServers, detectLocalServers } from "./local-detect.ts";
import { showToast } from "../toasts/hub.ts";

export const MODEL_PICK = "model.pick";
export const PROVIDER_LOGIN = "provider.login";
/** Opens the picker for one role's model (`/settings`); the argument is the role id. */
export const MODEL_PRESET = "model.preset";
/** Turns the public model catalogs on (models.sources = all recommended) and refreshes the picker's list. */
export const MODEL_CATALOGS_ON = "model.catalogsOn";
export const MODEL_CYCLE = "model.cycle";
export const MODEL_CYCLE_BACK = "model.cycleBack";
export const MODEL_ROLE_PICK = "model.role.pick";
/** Opens the reasoning levels of the model in use; `/effort` without a level runs it. */
export const MODEL_SAVE_DEFAULT = "model.saveDefault";
export const MODEL_LEVELS = "model.levels";
export const SESSION_LOGOUT = "session.logout";
/** Scans the default loopback ports for Ollama, LM Studio and llama.cpp; only on this explicit action. */
export const MODEL_DETECT_LOCAL = "model.detectLocal";

/**
 * `/model` and `/login`: the model picker (grouped by provider, searchable, with what each model can
 * do) and the provider sign-in sheet (browser, device code, API key, sign-out), both over the
 * runtime's accounts. Built per client because the source comes from the runtime attachment.
 */
export function modelsFeature(deps: {
  readonly source: ModelsSource;
  /** Saves the model a role was bound to; the reason it could not be saved otherwise. */
  readonly bindRole: (role: ModelRole, binding: RoleBinding) => ActionResult;
  /** Keeps the recently chosen models between runs. */
  readonly saveRecent: (keys: readonly string[]) => void;
  /** Keeps the model presets; the reason they could not be saved otherwise. */
  readonly savePresets: (presets: ModelPresets) => ActionResult;
  /** Sets a service tier; the reason it could not be saved otherwise. */
  readonly setTier: (control: TierControl, value: string) => ActionResult;
  /** Sets the tier of a model id in `models.modelTiers`, or clears it; the reason it could not be saved otherwise. */
  readonly setModelTier: (model: string, tier: string | undefined) => ActionResult;
  /** Sets the context window of a model id in `models.contextWindows`, or clears it for the standard one. */
  readonly setContextWindow: (model: string, tokens: number | undefined) => ActionResult;
  /** Sets `models.sources`; the reason it could not be saved otherwise. */
  readonly setSources: (sources: readonly ModelSource[]) => ActionResult;
  /** Keeps the catalog hint hidden; the reason it could not be saved otherwise. */
  readonly dismissCatalogHint: () => ActionResult;
  /** Sets `effort.default`; the reason it could not be saved otherwise. */
  readonly setEffortDefault: (value: string) => ActionResult;
  /** Resolves once the runtime holds the settings saved so far. */
  readonly settled?: () => Promise<void>;
}): Feature {
  return {
    id: "models",
    install({ slots, actions, config, app }) {
      const settings = () => config.get().models;
      const setModel = (model: string | undefined): void =>
        app.set((state) =>
          state.runtime === undefined
            ? state
            : {
                ...state,
                runtime: { ...state.runtime, ...(model === undefined ? {} : { model }) },
              },
        );
      const login = createLogin({
        source: deps.source,
        config: settings,
        signedIn: (message) => app.set((state) => ({ ...state, signedIn: message })),
        switched: (entry) => {
          setModel(entry.model);
          app.set((state) => ({ ...state, modelChosen: entry.name }));
        },
      });
      const picker = createPicker({
        source: deps.source,
        config: settings,
        switched: (entry, controls) => {
          setModel(entry.model);
          app.set((state) => ({ ...state, modelChosen: entry.name }));
          showEffort(app, controls?.effort);
        },
        bindRole: deps.bindRole,
        roles: () => config.get().modelRoles.roles,
        saveRecent: deps.saveRecent,
        presets: () => config.get().modelPresets,
        savePresets: deps.savePresets,
        setTier: deps.setTier,
        setModelTier: deps.setModelTier,
        setContextWindow: deps.setContextWindow,
        setSources: deps.setSources,
        dismissCatalogHint: deps.dismissCatalogHint,
        setEffortDefault: deps.setEffortDefault,
        ...(deps.settled === undefined ? {} : { settled: deps.settled }),
      });
      const surface = slots.register({
        slot: "palette",
        owner: "models",
        op: { kind: "add" },
        render: () => (
          <>
            <PickerView
              picker={picker}
              signIn={(id) => void login.open({ provider: id, done: () => void picker.open() })}
              said={(result) =>
                showToast(
                  app,
                  result.ok
                    ? { tone: "success", text: result.message ?? "" }
                    : { tone: "danger", text: result.reason },
                )
              }
            />
            <LoginView login={login} />
          </>
        ),
      });
      // The status line names the model from the start, not only after the first pick, and again
      // when the runtime attaches after the screen was drawn.
      const nameModel = async (): Promise<void> => {
        const model = await deps.source.current();
        if (app.get().runtime?.model !== undefined) return;
        const effort = (await deps.source.controls())?.effort;
        // A pick made while the effort was read is newer than this answer: it stands.
        if (app.get().runtime?.model !== undefined) return;
        setModel(model);
        showEffort(app, effort);
      };
      void nameModel();
      let attached = app.get().runtime !== undefined;
      const stopWatching = app.subscribe(() => {
        const now = app.get().runtime !== undefined;
        if (now && !attached) void nameModel();
        attached = now;
      });
      const undoPick = actions.provide({
        id: MODEL_PICK,
        slash: ["model"],
        run: (query) => picker.open(undefined, query?.trim()),
      });
      const undoPreset = actions.provide({
        id: MODEL_PRESET,
        // A name switches at once; none opens the model page, whose Presets list is the way to pick.
        run: (name) =>
          name?.trim() ? picker.applyPreset(name.trim()) : picker.open(undefined, ""),
      });
      const undoCatalogs = actions.provide({
        id: MODEL_CATALOGS_ON,
        title: "Turn on public model catalogs",
        run: () => picker.turnOnCatalogs(),
      });
      const undoCycle = actions.provide({
        id: MODEL_CYCLE,
        run: () => picker.cycle(1),
      });
      const undoCycleBack = actions.provide({
        id: MODEL_CYCLE_BACK,
        run: () => picker.cycle(-1),
      });
      const undoRole = actions.provide({
        id: MODEL_ROLE_PICK,
        palette: false,
        run: (id) =>
          (MODEL_ROLES as readonly string[]).includes(id ?? "")
            ? picker.open(id as ModelRole)
            : { ok: false, reason: `unknown model role ${id ?? ""}` },
      });
      const undoLogin = actions.provide({
        id: PROVIDER_LOGIN,
        slash: ["login"],
        run: (provider) => login.open(provider === undefined ? {} : { provider }),
      });
      const undoSaveDefault = actions.provide({
        id: MODEL_SAVE_DEFAULT,
        title: "Save model as profile default",
        run: () => deps.source.saveAsDefault(),
      });
      const undoLevels = actions.provide({
        id: MODEL_LEVELS,
        run: () => picker.openLevels(),
      });
      const undoDetect = actions.provide({
        id: MODEL_DETECT_LOCAL,
        title: "Detect local model servers",
        run: async () => {
          showToast(app, {
            tone: "info",
            durationMs: 0,
            text: describeLocalServers(await detectLocalServers()),
          });
          return { ok: true };
        },
      });
      // /logout opens the sign-in sheet, whose first group is the accounts signed in to.
      const undoLogout = actions.provide({
        id: SESSION_LOGOUT,
        run: (provider) => login.open(provider === undefined ? {} : { provider }),
      });
      return () => {
        undoDetect();
        undoLevels();
        undoSaveDefault();
        undoLogout();
        stopWatching();
        undoPick();
        undoRole();
        undoPreset();
        undoCatalogs();
        undoCycle();
        undoCycleBack();
        undoLogin();
        picker.close();
        login.close();
        if (surface.ok) surface.registration.dispose();
      };
    },
  };
}
