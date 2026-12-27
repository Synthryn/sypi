import { homedir } from "node:os";
import { createElement } from "react";
import { homeFolderPrompt } from "../../config/domains/home-folder.ts";
import type { Settings } from "../../config/settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { HomeFolderDialog } from "./view.tsx";
import { realPath } from "../../../../../packages/protocol/src/real-path.ts";

export interface HomeFolderQuestion {
  readonly open: Store<boolean>;
  /** Work here this time; the question comes again next start. */
  yes(): void;
  no(): void;
  /** Work here and stop asking: saved as `startup.homeFolderPrompt = never`. */
  never(): void;
}

/**
 * Asks once before working in the home folder, where the agent could read and change everything.
 * Silent in any other folder, or once `startup.homeFolderPrompt` is `never`.
 */
export function homeFolderFeature(deps: {
  readonly settings: Settings;
  readonly workspace: string;
  readonly home?: string;
  /** Leave the app (No in the question); the feature gives the app's quit action by default. */
  readonly exit?: () => void;
}): { readonly feature: Feature; readonly question: HomeFolderQuestion } {
  const { settings } = deps;
  const open = createStore(
    deps.workspace === (deps.home ?? realPath(homedir())) &&
      settings.get(homeFolderPrompt) === "ask",
  );
  let quit: (() => void) | undefined;
  const question: HomeFolderQuestion = {
    open,
    yes: () => open.set(false),
    no: () => {
      open.set(false);
      (deps.exit ?? quit)?.();
    },
    never() {
      // A global save outlives the run; where it cannot be saved the answer holds for this run only.
      if (!settings.set(homeFolderPrompt, "never", "global").ok)
        settings.set(homeFolderPrompt, "never", "live");
      open.set(false);
    },
  };
  const feature: Feature = {
    id: "home-folder",
    install({ slots, actions }) {
      quit = () => void actions.run("app.quit");
      const dialog = slots.register({
        slot: "palette",
        owner: "home-folder",
        op: { kind: "add" },
        render: () => createElement(HomeFolderDialog, { question }),
      });
      return () => {
        if (dialog.ok) dialog.registration.dispose();
      };
    },
  };
  return { feature, question };
}
