import type { ModelsSource } from "../../runtime/models.ts";
import type { Feature } from "../feature.ts";
import { createLogin } from "./login.ts";
import { LoginView } from "./login-view.tsx";
import { createPicker } from "./picker.ts";
import { PickerView } from "./picker-view.tsx";

export const MODEL_PICK = "model.pick";
export const PROVIDER_LOGIN = "provider.login";

/**
 * `/model` and `/login`: the model picker (grouped by provider, searchable, with what each model can
 * do) and the provider sign-in sheet (browser, device code, API key, sign-out), both over the
 * runtime's accounts. Built per client because the source comes from the runtime attachment.
 */
export function modelsFeature(deps: { readonly source: ModelsSource }): Feature {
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
      });
      const picker = createPicker({
        source: deps.source,
        config: settings,
        switched: (entry) => setModel(entry.model),
      });
      const surface = slots.register({
        slot: "palette",
        owner: "models",
        op: { kind: "add" },
        render: (() => (
          <>
            <PickerView
              picker={picker}
              signIn={(id) => void login.open({ provider: id, done: () => void picker.open() })}
            />
            <LoginView login={login} />
          </>
        )) as never,
      });
      // The status line names the model from the start, not only after the first pick, and again
      // when the runtime attaches after the screen was drawn.
      const nameModel = async (): Promise<void> => {
        const model = await deps.source.current();
        if (app.get().runtime?.model === undefined) setModel(model);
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
        title: "Choose model",
        slash: ["model"],
        run: () => picker.open(),
      });
      const undoLogin = actions.provide({
        id: PROVIDER_LOGIN,
        title: "Sign in to a provider",
        slash: ["login"],
        run: () => login.open(),
      });
      return () => {
        stopWatching();
        undoPick();
        undoLogin();
        picker.close();
        login.close();
        if (surface.ok) surface.registration.dispose();
      };
    },
  };
}
