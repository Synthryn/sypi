import { join } from "node:path";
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
  createRecents,
  fileStorage,
  memoryStorage,
  recentKey,
  splitKey,
  type Recents,
  type RecentsStorage,
} from "./recents.ts";
import {
  SCOPE_IDS,
  capturedMessages,
  clampLabel,
  excerpt,
  parseQuery,
  rank,
  scopeWords,
  type ScopeId,
} from "./scopes.ts";

export const PALETTE_OPEN = "palette.open";
export const PALETTE_CLEAR_RECENTS = "palette.clearRecents";
const RECENT = "recent";
const SETTINGS_OPEN = "settings.open";
const PROFILE_PICK = "profile.pick";

/** What the palette lists beyond actions, sessions and settings. */
export interface PaletteDeps {
  /** Names of the profiles that exist. */
  readonly profiles?: () => readonly string[];
  /** Where each profile's recents are kept; under `home` when that is given, else in memory. */
  readonly recents?: (profile: string) => RecentsStorage;
  /** The SyPi home, whose `palette-recents` folder holds one file per profile. */
  readonly home?: string;
  /** The clock the recents age by. */
  readonly now?: () => number;
}

/** What chosen entries are remembered as, bound to the profile in use. */
export interface RecentUse {
  record(scope: string, id: string): void;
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
 * searched only under their own scope word. `recent` are the remembered entries (`scope:id`),
 * listed first while nothing is typed.
 */
export function paletteSources(
  config: SypiConfig,
  actions: ActionRegistry,
  client: ClientStore,
  deps: PaletteDeps = {},
  recent: readonly string[] = [],
): CommandPaletteSource[] {
  const palette = config.palette;
  const clamp = (list: readonly CommandPaletteItem[]): readonly CommandPaletteItem[] =>
    list.map((item) => ({ ...item, label: clampLabel(item.label, palette.labelLength) }));
  const lists = new Map<string, (text: string) => readonly CommandPaletteItem[]>();
  let remembered: CommandPaletteItem[] | undefined;
  /** The remembered entries that still exist, in order, each keyed `scope:id`. */
  const rememberedItems = (): readonly CommandPaletteItem[] => {
    remembered ??= palette.recents
      ? recent
          .flatMap((key) => {
            const { scope, id } = splitKey(key);
            const found = lists
              .get(scope)?.("")
              .find((item) => item.id === id);
            return found === undefined ? [] : clamp([{ ...found, id: key }]);
          })
          .slice(0, palette.recentsShown)
      : [];
    return remembered;
  };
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
      if (scope !== id && !(scope === undefined && open)) return [];
      const list = clamp(items(text));
      if (scope !== undefined || text !== "") return list;
      // Entries listed under Recent are not repeated in their own group.
      const shown = new Set(rememberedItems().map((item) => item.id));
      return list.filter((item) => !shown.has(recentKey(id, item.id)));
    },
  });
  const register = (
    id: ScopeId,
    title: string,
    items: (text: string) => readonly CommandPaletteItem[],
    open = true,
  ): CommandPaletteSource => {
    lists.set(id, items);
    return source(id, title, items, open);
  };
  const sources: CommandPaletteSource[] = [
    {
      id: RECENT,
      title: palette.recentsTitle,
      items: (query) => {
        const { scope, text } = parseQuery(query, config);
        return scope === undefined && text === "" ? rememberedItems() : [];
      },
    },
    register("commands", palette.commandsTitle, (text) => {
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
      register("sessions", palette.sessionsTitle, (text) =>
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
    sources.push(register("settings", palette.settingsTitle, (text) => rank(SETTING_ITEMS, text)));
  }
  if (palette.profiles && deps.profiles !== undefined) {
    const names = deps.profiles;
    sources.push(
      register("profiles", palette.profilesTitle, (text) =>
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

/** Runs what a chosen entry stands for, and remembers it. */
export function choose(
  item: CommandPaletteItem,
  source: CommandPaletteSource,
  actions: ActionRegistry,
  client: ClientStore,
  use?: RecentUse,
): void {
  if (source.id === RECENT) {
    const { scope, id } = splitKey(item.id);
    choose({ ...item, id }, { ...source, id: scope }, actions, client, use);
    return;
  }
  if (source.id !== "messages") use?.record(source.id, item.id);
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
  recents,
  profile,
}: {
  readonly open: Store<boolean>;
  readonly actions: ActionRegistry;
  readonly client: ClientStore;
  readonly deps: PaletteDeps;
  readonly recents: Recents;
  readonly profile: () => string;
}): ReactElement | null {
  const { config } = useEnvironment();
  const isOpen = useStore(open, (value) => value);
  if (!isOpen) return null;
  const policy = { keep: config.palette.recentsKept, halfLifeDays: config.palette.recentsHalfLife };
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
      sources={paletteSources(
        config,
        actions,
        client,
        deps,
        recents.top(profile(), config.palette.recentsKept, policy),
      )}
      classes={LIST_CLASSES}
      onAction={(item, source) =>
        choose(
          item,
          source,
          actions,
          client,
          config.palette.recents
            ? { record: (scope, id) => recents.record(profile(), recentKey(scope, id), policy) }
            : undefined,
        )
      }
    />
  );
}

/** The command palette over actions, sessions, settings, profiles and the assistant's messages. */
export function createPaletteFeature(deps: PaletteDeps = {}): Feature {
  return {
    id: "palette",
    install({ slots, actions, client, app }) {
      const open = createStore(false);
      const recents = createRecents(
        deps.recents ??
          (deps.home === undefined
            ? memoryStorage()
            : fileStorage(join(deps.home, "palette-recents"))),
        deps.now,
      );
      const profile = (): string => app.get().runtime?.profile ?? "Default";
      slots.declare("palette", () => (
        <Palette
          open={open}
          actions={actions}
          client={client}
          deps={deps}
          recents={recents}
          profile={profile}
        />
      ));
      const undoClear = actions.provide({
        id: PALETTE_CLEAR_RECENTS,
        title: "Clear palette recents",
        run: () => recents.clear(profile()),
      });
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
        undoClear();
      };
    },
  };
}

export const paletteFeature: Feature = createPaletteFeature();
