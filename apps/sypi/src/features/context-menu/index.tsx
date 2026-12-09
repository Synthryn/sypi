import { join } from "node:path";
import { createStore } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { contextMenus } from "./controller.ts";
import { diffEntries } from "./items-diff.ts";
import { messageEntries, requestOf } from "./items-message.ts";
import { deriveRefs, refEntries } from "./items-refs.ts";
import { toolEntries } from "./items-tool.ts";
import { createRegistry } from "./registry.ts";
import { fileStorage } from "../ledger/file-storage.ts";
import { createPins, type PinStorage } from "./pins.ts";
import { PinsList } from "./pins-view.tsx";
import { SaveView, type SaveSheet } from "./save.tsx";
import { ContextMenuView } from "./view.tsx";
import { pluginEntries, pluginMenus } from "./plugin-items.ts";

export const CONTEXT_MENU_OPEN = "contextmenu.open";
export const PINS_OPEN = "pins.open";
export { contextMenus } from "./controller.ts";
export { useContextTarget } from "./target.ts";
export type { MenuEntry, MenuServices, TargetRef } from "./registry.ts";

/**
 * Context menus: right-click (or the menu key) on a message, tool card or path opens a menu of
 * actions that come from a registry (`contextMenus.registry`), so more items can be added
 * without touching the views; installed packages add theirs from their manifests. It also owns
 * message pins (`/pins`, kept in `deps.pins` between runs) and the save-code sheet.
 */
export function createContextMenuFeature(
  deps: { readonly home?: string; readonly pins?: PinStorage } = {},
): Feature {
  return {
    id: "context-menu",
    install({ slots, actions, client, app, config }) {
      const menus = contextMenus;
      const storage =
        deps.pins ??
        (deps.home === undefined ? undefined : fileStorage(join(deps.home, "pins.json")));
      const pins = createPins(storage, () => config.get().contextMenu.persistPins);
      const sheet = createStore<SaveSheet | undefined>(undefined);
      const pinsOpen = createStore(false);
      menus.installed += 1;
      menus.registry = createRegistry();
      const refs = {
        client,
        app,
        actions,
        config: () => config.get(),
        save: (target: { readonly code: string }) =>
          sheet.set({
            code: target.code,
            name: "",
            exists: undefined,
            problem: undefined,
          }),
      };
      let fromPackages: (() => void)[] = [];
      const syncPackages = (): void => {
        for (const step of fromPackages) step();
        fromPackages = pluginEntries(client, actions, pluginMenus.get()).map((entry) =>
          menus.registry.register(entry),
        );
      };
      syncPackages();
      const stopPackages = pluginMenus.subscribe(syncPackages);
      const undo = [
        ...messageEntries({ client, actions, pins }).map((entry) => menus.registry.register(entry)),
        ...diffEntries(actions).map((entry) => menus.registry.register(entry)),
        ...toolEntries(client, actions).map((entry) => menus.registry.register(entry)),
        ...refEntries(refs).map((entry) => menus.registry.register(entry)),
        ...deriveRefs(refs).map(({ kind, derive }) => menus.registry.derive(kind, derive)),
        actions.provide({
          id: CONTEXT_MENU_OPEN,
          title: "Open context menu",
          run() {
            const ui = config.get().contextMenu;
            if (!ui.enabled) return { ok: false, reason: ui.disabled };
            return menus.openFocused() ? undefined : { ok: false, reason: ui.nothingHere };
          },
        }),
        actions.provide({
          id: "message.retryLast",
          title: "Retry last request",
          async run() {
            const state = client.get();
            const sessionId = state.activeSessionId ?? "";
            if (
              Object.values(state.entities.runs).some(
                (r) => r.sessionId === sessionId && r.status === "running",
              )
            )
              return { ok: false, reason: "A run is in progress." };
            const last = state.entities.sessions[sessionId]?.messageIds.at(-1);
            const request = last === undefined ? "" : requestOf(client, last);
            if (request === "") return { ok: false, reason: "Nothing to retry." };
            return actions.run("session.send", request);
          },
        }),
        actions.provide({
          id: PINS_OPEN,
          title: "Pinned messages",
          run: () => pinsOpen.set(true),
        }),
      ];
      const view = slots.register({
        slot: "palette",
        owner: "context-menu",
        op: { kind: "add" },
        render: () => (
          <>
            <ContextMenuView menus={menus} client={client} />
            <SaveView sheet={sheet} client={client} app={app} actions={actions} />
            <PinsList open={pinsOpen} pins={pins} client={client} actions={actions} />
          </>
        ),
      });
      return () => {
        stopPackages();
        for (const step of fromPackages) step();
        for (const step of undo.toReversed()) step();
        if (view.ok) view.registration.dispose();
        menus.installed -= 1;
        menus.open.set(undefined);
        menus.focused.clear();
        menus.hovered = undefined;
        sheet.set(undefined);
        pinsOpen.set(false);
      };
    },
  };
}

export const contextMenuFeature: Feature = createContextMenuFeature();
