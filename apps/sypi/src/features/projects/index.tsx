import { readFileSync } from "node:fs";
import { createElement } from "react";
import { join } from "node:path";
import type { Feature } from "../feature.ts";
import type { LedgerStorage } from "../ledger/book.ts";
import { fileStorage } from "../ledger/file-storage.ts";
import { createProjects } from "./controller.ts";
import type { readFolder } from "./folder.ts";
import { ProjectsCard, ProjectsSheet } from "./view.tsx";

export const PROJECTS_OPEN = "projects.open";

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/**
 * The projects switcher: the folders the runtime has been opened in, pinned first then newest,
 * with branch and session count. `/projects` (`/p`, `/open`) opens it; a card on the home
 * dashboard lists the next few. Opening one moves the session there with `/cd`; the new-tab route
 * starts a session first. Folders are read only once the switcher or the card is shown.
 */
export function projectsFeature(
  deps: {
    /** The state folder; without one nothing is remembered between runs. */
    readonly home?: string;
    /** Test seams. */
    readonly storage?: LedgerStorage;
    readonly activity?: () => string | undefined;
    readonly now?: () => number;
    readonly folder?: typeof readFolder;
  } = {},
): Feature {
  return {
    id: "projects",
    install({ slots, app, actions, config }) {
      const memory = { text: undefined as string | undefined };
      const storage: LedgerStorage =
        deps.storage ??
        (deps.home === undefined
          ? { read: () => memory.text, write: (text) => void (memory.text = text) }
          : fileStorage(join(deps.home, "projects.json")));
      const activityPath =
        deps.home === undefined ? undefined : join(deps.home, "home-activity.json");
      const projects = createProjects({
        app,
        actions,
        storage,
        activity:
          deps.activity ??
          (() => (activityPath === undefined ? undefined : readText(activityPath))),
        config: () => config.get().projects,
        git: () => config.get().git.enabled,
        now: deps.now ?? Date.now,
        ...(deps.folder === undefined ? {} : { folder: deps.folder }),
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "projects",
        op: { kind: "add" },
        render: () => createElement(ProjectsSheet, { projects, app }),
      });
      const card = slots.register({
        slot: "home.card.projects",
        owner: "projects",
        op: { kind: "add" },
        render: () =>
          createElement(ProjectsCard, {
            projects,
            app,
            openSheet: () => projects.open(),
          }),
      });
      const undo = actions.provide({
        id: PROJECTS_OPEN,
        title: "Projects",
        run: () => projects.open(),
      });
      return () => {
        undo();
        projects.stop();
        projects.close();
        for (const result of [sheet, card]) if (result.ok) result.registration.dispose();
      };
    },
  };
}
