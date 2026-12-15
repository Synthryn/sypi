import { matchesChord } from "../composer/model.ts";
import { typeAhead } from "../../ui/type-ahead.ts";
import { join } from "node:path";
import type { ReactElement } from "react";
import { shippedCatalog } from "../../actions/defaults.ts";
import { buildCatalog } from "../../actions/catalog.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import { SETTINGS } from "../../config/definitions.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Feature } from "../feature.ts";
import { SESSION_RESUME } from "../library/index.tsx";
import { REVEAL_ACTION } from "../transcript/index.ts";
import { formatChord } from "../../ui/shortcut.ts";
import { testIdKey } from "../../ui/test-id.ts";
import { actionIconId, actionIconOf } from "../../actions/action-icons.ts";
import { PaletteSheet, type PaletteItem, type PaletteSource } from "./sheet.tsx";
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

const SETTING_ITEMS: readonly PaletteItem[] = SETTINGS.definitions.map((definition) => ({
  id: definition.id,
  label: definition.ui.label,
  icon: "settings",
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
): PaletteSource[] {
  const palette = config.palette;
  const clamp = (list: readonly PaletteItem[]): readonly PaletteItem[] =>
    list.map((item) => ({ ...item, label: clampLabel(item.label, palette.labelLength) }));
  const lists = new Map<string, (text: string) => readonly PaletteItem[]>();
  let remembered: PaletteItem[] | undefined;
  /** The remembered entries that still exist, in order, each keyed `scope:id`. */
  const rememberedItems = (): readonly PaletteItem[] => {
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
    items: (text: string) => readonly PaletteItem[],
    open = true,
  ): PaletteSource => ({
    id,
    title,
    // Commands keep the default `palette-item`; each other scope names its rows `palette-<scope>`.
    ...(id === "commands" ? {} : { rowPrefix: `palette-${id}` }),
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
    items: (text: string) => readonly PaletteItem[],
    open = true,
  ): PaletteSource => {
    lists.set(id, items);
    return source(id, title, items, open);
  };
  const sources: PaletteSource[] = [
    {
      id: RECENT,
      title: palette.recentsTitle,
      items: (query) => {
        const { scope, text } = parseQuery(query, config);
        return scope === undefined && text === "" ? rememberedItems() : [];
      },
    },
    register("commands", palette.commandsTitle, (text) => {
      const chords = new Map(shippedCatalog(config).actions.map((a) => [a.id, a.keys]));
      const listed = buildCatalog(actions.list(), config.actions).palette(); // user title, hidden
      const resolved = new Map(listed.map((a) => [a.id, a.title]));
      const ranked = rank(
        actions
          .list()
          .filter((action) => resolved.has(action.id) && action.id !== PALETTE_OPEN)
          .map((action) => {
            const key = chords.get(action.id)?.[0] ?? action.keys?.[0];
            const slash = action.slash?.[0];
            const shortcut =
              key !== undefined ? formatChord(key) : slash === undefined ? undefined : `/${slash}`;
            const unavailable = actions.inapplicable(action);
            return {
              id: action.id,
              label: resolved.get(action.id) ?? action.title,
              ...(unavailable !== undefined
                ? { description: unavailable, isDisabled: true }
                : action.subtitle === undefined
                  ? {}
                  : { description: action.subtitle }),
              icon: actionIconId(actionIconOf(action.id, action.icon)),
              ...(shortcut === undefined ? {} : { shortcut }),
              ...(action.slash === undefined && action.subtitle === undefined
                ? {}
                : { keywords: [...(action.slash ?? []), action.subtitle ?? ""].join(" ") }),
              ...(action.owner === undefined || action.owner === "core"
                ? {}
                : { owner: action.owner }),
            };
          }),
        text,
      );
      // What cannot run right now sinks below what can, instead of leading the list. With nothing
      // typed, the featured commands lead, in the order the setting names them.
      const lead = text === "" ? palette.featured.split(/\s+/u) : [];
      const place = (item: { readonly id: string }): number => {
        const at = lead.indexOf(item.id);
        return at < 0 ? lead.length : at;
      };
      const usable = ranked.filter((item) => !("isDisabled" in item));
      return [
        ...(lead.length === 0 ? usable : usable.toSorted((a, b) => place(a) - place(b))),
        ...ranked.filter((item) => "isDisabled" in item),
      ];
    }),
  ];
  if (palette.sessions) {
    sources.push(
      register("sessions", palette.sessionsTitle, (text) =>
        rank(
          Object.values(client.get().entities.sessions).map((session) => ({
            id: session.id,
            testKey: testIdKey(session.title) || "untitled",
            label: session.title === "" ? session.id : session.title,
            icon: "session" as const,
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
          names().map((name) => ({ id: name, label: name, icon: "user" as const })),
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
          const items: PaletteItem[] = [];
          // The list shows at most `maxResults`, so excerpts are made for those only.
          for (const message of capturedMessages(client.get())) {
            if (items.length >= palette.maxResults) break;
            if (!message.lower.includes(needle)) continue;
            items.push({
              id: message.id,
              testKey: String(items.length),
              label: excerpt(message.text, text, palette.messageExcerpt),
              icon: "assistant",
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
  item: PaletteItem,
  source: PaletteSource,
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
  const scopeChips = SCOPE_IDS.flatMap((id) =>
    words[id] === "" ? [] : [{ id, label: words[id], testId: `palette-scope-${id}` }],
  );
  return (
    <PaletteSheet
      title={config.palette.title}
      placeholder={config.palette.placeholder}
      maxResults={config.palette.maxResults}
      emptyLabel={config.palette.emptyLabel}
      hints={config.palette.hints}
      scopeChips={scopeChips}
      width={config.palette.width}
      onClose={() => open.set(false)}
      sources={paletteSources(
        config,
        actions,
        client,
        deps,
        recents.top(profile(), config.palette.recentsKept, policy),
      )}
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
let opening: { readonly of: SypiConfig; readonly chords: readonly string[] } | undefined;
/** The chords that open the palette under the user's key settings (presets and rebinds included). */
function openingChords(config: SypiConfig): readonly string[] {
  if (opening?.of !== config) {
    const chords = shippedCatalog(config)
      .actions.filter((action) => action.id === PALETTE_OPEN)
      .flatMap((action) => action.keys);
    opening = { of: config, chords };
  }
  return opening.chords;
}

export function createPaletteFeature(deps: PaletteDeps = {}): Feature {
  return {
    id: "palette",
    install({ slots, actions, client, app, config }) {
      const open = createStore(false);
      const recents = createRecents(
        deps.recents ??
          (deps.home === undefined
            ? memoryStorage()
            : fileStorage(join(deps.home, "palette-recents"))),
        deps.now,
      );
      const profile = (): string => app.get().runtime?.profile ?? "Default";
      // The lowest priority draws last: the palette stays above the pages and sheets that share this
      // slot, whichever of them was opened first.
      const drawn = slots.register({
        slot: "palette",
        owner: "palette",
        op: { kind: "add" },
        priority: -1000,
        render: () => (
          <Palette
            open={open}
            actions={actions}
            client={client}
            deps={deps}
            recents={recents}
            profile={profile}
          />
        ),
      });
      const undoClear = actions.provide({
        id: PALETTE_CLEAR_RECENTS,
        run: () => recents.clear(profile()),
      });
      // Keys typed right after the opening key belong to the search field, which mounts a frame later.
      const show = (): void => {
        if (!open.get()) typeAhead.arm();
        open.set(true);
      };
      const undoOpensWith = typeAhead.opensWith(
        (event) =>
          !open.get() && openingChords(config.get()).some((chord) => matchesChord(event, chord)),
      );
      const undoOpen = actions.provide({
        id: PALETTE_OPEN,
        run: show,
      });
      return () => {
        if (drawn.ok) drawn.registration.dispose();
        undoOpensWith();
        undoOpen();
        undoClear();
      };
    },
  };
}

export const paletteFeature: Feature = createPaletteFeature();
