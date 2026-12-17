import { createElement } from "react";
import { useStore } from "../../state/store.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import type { ProfileAdmin } from "../../runtime/profile-admin.ts";
import type { Settings } from "../../config/settings.ts";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { createOnboardingPage, type OnboardingPage, type ThemeChoice } from "./page.ts";
import { useUiMode } from "../../slots/slot.tsx";
import { CliOnboarding } from "./cli.tsx";
import { OnboardingView } from "./view.tsx";

export const ONBOARDING_RUN = "onboarding.run";
const OWNER = "onboarding";

function Current({
  page,
  app,
  models,
}: {
  readonly page: OnboardingPage;
  readonly app: AppStore;
  readonly models: ModelsSource;
}) {
  const mode = useUiMode();
  const current = useStore(app, (s) => s.themeId);
  const signedIn = useStore(app, (s) => s.signedIn);
  const modelChosen = useStore(app, (s) => s.modelChosen);
  if (mode === "minimal") return createElement(CliOnboarding, { page, app, models });
  return createElement(OnboardingView, {
    page,
    current,
    signedIn,
    modelChosen,
  });
}

/**
 * The first-run flow: a full page over the transcript until it is finished or skipped, then never
 * again (`onboarding.done`); `onboarding.run` in the palette starts it again.
 */
export function onboardingFeature(deps: {
  readonly settings: Settings;
  /** Every theme the app offers. */
  readonly themes: () => readonly ThemeChoice[];
  /** The runtime's grants and profile transfer, for the starter, import and grants steps. */
  readonly admin: ProfileAdmin;
  /** What the bundles step reviews and installs through. */
  readonly extensions: ExtensionsSource;
  /** The providers the provider step lists. */
  readonly models: ModelsSource;
  /** Open on install when `onboarding.done` is false; false for fixtures and scripted runs. */
  readonly auto: boolean;
}): Feature {
  return {
    id: "onboarding",
    install({ slots, actions, config, app }) {
      const page = createOnboardingPage({
        settings: deps.settings,
        app,
        actions,
        config: () => config.get(),
        themes: deps.themes,
        admin: deps.admin,
        extensions: deps.extensions,
        models: deps.models,
      });
      let shown: (() => void) | undefined;
      const show = (slotsOf: SlotRegistry): (() => void) => {
        const held = slotsOf.register({
          slot: "takeover",
          owner: OWNER,
          op: { kind: "add" },
          render: () => createElement(Current, { page, app, models: deps.models }),
        });
        return () => {
          if (held.ok) held.registration.dispose();
        };
      };
      const sync = (): void => {
        const open = page.state.get().open;
        if (open && shown === undefined) shown = show(slots);
        else if (!open && shown !== undefined) {
          shown();
          shown = undefined;
        }
      };
      const stop = page.state.subscribe(sync);
      const undo = actions.provide({
        id: ONBOARDING_RUN,
        title: config.get().onboarding.text["runTitle"] ?? "Run onboarding",
        slash: ["onboarding"],
        run: () => page.open(),
      });
      // The runtime may attach after the bundles step opened: its catalog is read again then.
      const unwatch = deps.extensions.onChanged?.(() => page.reloadBundles());
      if (deps.auto && !config.get().onboarding.done) page.open();
      return () => {
        unwatch?.();
        undo();
        stop();
        shown?.();
        shown = undefined;
      };
    },
  };
}
