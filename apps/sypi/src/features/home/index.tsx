import { createElement } from "react";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import type { RuntimeControl } from "../../runtime/control.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Feature } from "../feature.ts";
import { WelcomeCard, type HomeProps } from "../transcript/empty.tsx";
import { fileStorage } from "../ledger/file-storage.ts";
import type { LedgerStorage } from "../ledger/book.ts";
import { closePages } from "../page.ts";
import { watchActivity } from "./activity.ts";
import { createHomeData } from "./data.ts";
import { HomeView } from "./view.tsx";
import { readWorkspace } from "./workspace.ts";

const HOME_FOCUS = "home.focus";

/**
 * The home dashboard: replaces the welcome card (slot `home`) while a conversation is empty.
 * Recent sessions come from the runtime's catalogue; where they ran, how many messages they
 * hold and when they last moved is kept by this client (`home/home-activity.json`). Today's usage
 * is read from the stats ledger. Plugin cards arrive through the `home.card.*` slots.
 */
export function homeFeature(deps: {
  readonly control: RuntimeControl;
  /** The state folder; without one nothing is remembered between runs. */
  readonly home?: string;
  readonly now?: () => number;
  readonly seed?: number;
  readonly workspace?: typeof readWorkspace;
  readonly activityStorage?: LedgerStorage;
  readonly ledger?: () => string | undefined;
}): Feature {
  return {
    id: "home",
    install({ slots, client, app, actions, config }) {
      const now = deps.now ?? Date.now;
      const memory: LedgerStorage = { read: () => undefined, write: () => undefined };
      const storage =
        deps.activityStorage ??
        (deps.home === undefined ? memory : fileStorage(join(deps.home, "home-activity.json")));
      const activity = watchActivity({
        client,
        app,
        storage,
        now,
        isPrivate: () => config.get().privacy.private,
      });
      const ledgerPath = deps.home === undefined ? undefined : join(deps.home, "stats-ledger.json");
      const data = createHomeData({
        library: () => deps.control.library,
        activity: () => activity.book(),
        ledger:
          deps.ledger ??
          (() => {
            try {
              return ledgerPath === undefined ? undefined : readFileSync(ledgerPath, "utf8");
            } catch {
              return undefined;
            }
          }),
        config: () => ({
          home: config.get().emptyState.home,
          utc: config.get().stats.utc,
          placeholder: config.get().switching.newName,
          git: config.get().git.enabled,
        }),
        now,
        workspace: deps.workspace ?? readWorkspace,
        active: () => client.get().activeSessionId,
        seed: deps.seed ?? Math.random(),
      });
      const focus: { current: (() => boolean) | undefined } = { current: undefined };
      const Home = (props: HomeProps) =>
        useEnvironment().config.emptyState.home.enabled
          ? createElement(HomeView, { ...props, data, now, focus })
          : createElement(WelcomeCard, props);
      const surface = slots.register({
        slot: "home",
        owner: "home",
        op: { kind: "replace" },
        mode: "full",
        render: (props: HomeProps) => createElement(Home, props),
      });
      const undo = actions.provide({
        id: HOME_FOCUS,
        // The dashboard is the empty conversation's: from a conversation with messages, home is a fresh session.
        run: async () => {
          // A page over the conversation (Settings) is left first; an empty conversation then shows home.
          if (slots.resolve("transcript").some((item) => item.owner === "settings")) {
            return actions.run("settings.close");
          }
          // So is any other full-screen page; the conversation underneath is as it was.
          if (closePages(slots)) return { ok: true };
          if (focus.current?.() === true) return { ok: true };
          if (!config.get().emptyState.home.enabled)
            return { ok: false, reason: "the home dashboard is not shown" };
          return actions.run("session.new");
        },
      });
      return () => {
        undo();
        activity.stop();
        if (surface.ok) surface.registration.dispose();
      };
    },
  };
}
