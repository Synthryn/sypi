import { createElement } from "react";
import type { PluginGuidedSetup } from "../../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { DestinationsSource } from "../../runtime/destinations.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileEditorSource } from "../../runtime/profile-editor.ts";
import type { Feature } from "../feature.ts";
import { createForgeSetup } from "./model.ts";
import { ForgeSetupSheet } from "./view.tsx";

export const FORGE_SETUP_OPEN = "forge-setup.open";
export const FORGE_SETUP_API_OPEN = "forge-setup.open-api";

const RECIPES: readonly { recipe: PluginGuidedSetup; action: string; title: string }[] = [
  { recipe: "git-host", action: FORGE_SETUP_OPEN, title: "Connect a Git host" },
  { recipe: "git-host-api", action: FORGE_SETUP_API_OPEN, title: "Connect a Git API" },
];

/**
 * Guided Git host setup (palette actions `forge-setup.open`, `forge-setup.open-api`): one form that
 * creates the network destinations the Git host package needs, writes its package settings into the
 * active profile and stores the token, instead of three separate trips through Destinations, the
 * profile and tokens. Each recipe configures the installed package that declares it.
 */
export function forgeSetupFeature(deps: {
  readonly destinations: DestinationsSource;
  readonly editor: ProfileEditorSource;
  readonly extensions: ExtensionsSource;
}): Feature {
  return {
    id: "forge-setup",
    install({ slots, actions, config }) {
      const parts = RECIPES.map(({ recipe, action, title }) => {
        const setup = createForgeSetup(deps, () => config.get().forgeSetup, recipe);
        const sheet = slots.register({
          slot: "palette",
          owner: `forge-setup:${recipe}`,
          op: { kind: "add" },
          render: (() => createElement(ForgeSetupSheet, { setup })) as never,
        });
        const undo = actions.provide({ id: action, title, run: () => setup.open() });
        return () => {
          undo();
          setup.close();
          if (sheet.ok) sheet.registration.dispose();
        };
      });
      return () => parts.forEach((undo) => undo());
    },
  };
}
