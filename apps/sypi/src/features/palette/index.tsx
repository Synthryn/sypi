import { CommandPalette, type CommandPaletteItem, type CommandPaletteSource } from "sytui";
import type { ReactElement } from "react";
import { defaultCatalog } from "../../actions/defaults.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import { SETTINGS } from "../../config/definitions.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, useStore, type Store } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Feature } from "../feature.ts";
import { SESSION_RESUME } from "../library/index.tsx";
import { fill } from "../todos/model.ts";
import { REVEAL_ACTION } from "../transcript/index.ts";
import { LIST_CLASSES } from "./classes.ts";
import {
  SCOPE_IDS,
  capturedMessages,
  excerpt,
  parseQuery,
  rank,
  scopeWords,
  type ScopeId,
} from "./scopes.ts";

export const PALETTE_OPEN = "palette.open";
const SETTINGS_OPEN = "settings.open";
const PROFILE_PICK = "profile.pick";

/** What the palette lists beyond actions, sessions and settings. */
export interface PaletteDeps {
  /** Names of the profiles that exist. */
  readonly profiles?: () => readonly string[];
}

const SETTING_ITEMS: readonly CommandPaletteItem[] = SETTINGS.definitions.map((definition) => ({
  id: definition.id,
  label: definition.ui.label,
  description: `${definition.ui.tab} / ${definition.ui.group}`,
  keywords: `${definition.id} ${definition.description}`,
}));

/**
 * Every palette entry: what it runs is decided by the source it came from. A query that starts
 * with a scope word (`@sessions`, ...) searches that source alone; the assistant's messages are
 * searched only under their own scope word.
 */
export function paletteSources(
  config: SypiConfig,
  actions: ActionRegistry,
  client: ClientStore,
  deps: PaletteDeps = {},
): CommandPaletteSource[] {
  const palette = config.palette;
  /** A source that answers for itself: nothing unless its scope is asked (or none and `open`). */
  const source = (
    id: ScopeId,
    title: string,
    items: (text: string) => readonly CommandPaletteItem[],
    open = true,
  ): CommandPaletteSource => ({
    id,
    title,
    items: (query) => {
      const { scope, text } = parseQuery(query, config);
      return scope === id || (scope === undefined && open) ? items(text) : [];
    },
  });
  const sources = [
    source("commands", palette.commandsTitle, (text) => {
      const chords = new Map(defaultCatalog(config).actions.map((a) => [a.id, a.keys]));
      return rank(
        actions
          .list()
          .filter((action) => action.palette !== false && action.id !== PALETTE_OPEN)
          .map((action) => {
            const shortcut = chords.get(action.id)?.[0] ?? action.keys?.[0];
            return {
              id: action.id,
              label: action.title,
              ...(shortcut === undefined ? {} : { shortcut }),
              ...(action.slash === undefined ? {} : { keywords: action.slash.join(" ") }),
              ...(action.owner === undefined || action.owner === "core"
                ? {}
                : { owner: action.owner }),
            };
          }),
        text,
      );
    }),
  ];
  if (palette.sessions) {
    sources.push(
      source("sessions", palette.sessionsTitle, (text) =>
        rank(
          Object.values(client.get().entities.sessions).map((session) => ({
            id: session.id,
            label: session.title === "" ? session.id : session.title,
            keywords: session.id,
          })),
          text,
        ),
      ),
    );
  }
  if (palette.settings) {
    sources.push(source("settings", palette.settingsTitle, (text) => rank(SETTING_ITEMS, text)));
  }
  if (palette.profiles && deps.profiles !== undefined) {
    const names = deps.profiles;
    sources.push(
      source("profiles", palette.profilesTitle, (text) =>
        rank(
          names().map((name) => ({ id: name, label: name })),
          text,
        ),
      ),
    );
  }
  if (palette.messages) {
    sources.push(
      source(
        "messages",
        palette.messagesTitle,
        (text) => {
          const needle = text.toLowerCase();
          const items: CommandPaletteItem[] = [];
          // The list shows at most `maxResults`, so excerpts are made for those only.
          for (const message of capturedMessages(client.get())) {
            if (items.length >= palette.maxResults) break;
            if (!message.lower.includes(needle)) continue;
            items.push({
              id: message.id,
              label: excerpt(message.text, text, palette.messageExcerpt),
            });
          }
          return items;
        },
        false,
      ),
    );
  }
  return sources;
}

/** Runs what a chosen entry stands for. */
export function choose(
  item: CommandPaletteItem,
  source: CommandPaletteSource,
  actions: ActionRegistry,
  client: ClientStore,
): void {
  if (source.id === "sessions") {
    // Without a runtime that can switch, an entry still shows the session's stored transcript.
    if (actions.get(SESSION_RESUME) === undefined) client.switchSession(item.id);
    else void actions.run(SESSION_RESUME, item.id);
  } else if (source.id === "settings") void actions.run(SETTINGS_OPEN, item.id);
  else if (source.id === "profiles") void actions.run(PROFILE_PICK, item.id);
  else if (source.id === "messages") void actions.run(REVEAL_ACTION, item.id);
  else void actions.run(item.id);
}

function Palette({
  open,
  actions,
  client,
  deps,
}: {
  readonly open: Store<boolean>;
  readonly actions: ActionRegistry;
  readonly client: ClientStore;
  readonly deps: PaletteDeps;
}): ReactElement | null {
  const { config } = useEnvironment();
  const isOpen = useStore(open, (value) => value);
  if (!isOpen) return null;
  const words = scopeWords(config);
  const scopes = SCOPE_IDS.map((id) => words[id])
    .filter((word) => word !== "")
    .join(" ");
  return (
    <CommandPalette
      isOpen
      onOpenChange={(next) => open.set(next)}
      title={config.palette.title}
      placeholder={config.palette.placeholder}
      maxResults={config.palette.maxResults}
      emptyLabel={config.palette.emptyLabel}
      hints={fill(config.palette.hints, { scopes })}
      sources={paletteSources(config, actions, client, deps)}
      classes={LIST_CLASSES}
      onAction={(item, source) => choose(item, source, actions, client)}
    />
  );
}

/** The command palette over actions, sessions, settings, profiles and the assistant's messages. */
export function createPaletteFeature(deps: PaletteDeps = {}): Feature {
  return {
    id: "palette",
    install({ slots, actions, client }) {
      const open = createStore(false);
      slots.declare("palette", () => (
        <Palette open={open} actions={actions} client={client} deps={deps} />
      ));
      const undoOpen = actions.provide({
        id: PALETTE_OPEN,
        title: "Command palette",
        run: () => open.set(true),
      });
      // Help is the searchable list of every command with its keys.
      const undoHelp = actions.provide({
        id: "help.open",
        title: "Help",
        run: () => open.set(true),
      });
      return () => {
        undoOpen();
        undoHelp();
      };
    },
  };
}

export const paletteFeature: Feature = createPaletteFeature();
