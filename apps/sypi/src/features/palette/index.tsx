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

export const PALETTE_OPEN = "palette.open";
const SETTINGS_OPEN = "settings.open";

/** Every palette entry: what it runs is decided by the source it came from. */
export function paletteSources(
  config: SypiConfig,
  actions: ActionRegistry,
  client: ClientStore,
): CommandPaletteSource[] {
  const chords = new Map(defaultCatalog(config).actions.map((a) => [a.id, a.keys]));
  const commands: CommandPaletteItem[] = actions
    .list()
    .filter((action) => action.palette !== false && action.id !== PALETTE_OPEN)
    .map((action) => {
      const shortcut = chords.get(action.id)?.[0] ?? action.keys?.[0];
      return {
        id: action.id,
        label: action.title,
        ...(shortcut === undefined ? {} : { shortcut }),
        ...(action.slash === undefined ? {} : { keywords: action.slash.join(" ") }),
        ...(action.owner === undefined || action.owner === "core" ? {} : { owner: action.owner }),
      };
    });
  const sources: CommandPaletteSource[] = [
    { id: "commands", title: config.palette.commandsTitle, items: commands },
  ];
  if (config.palette.sessions) {
    const sessions = Object.values(client.get().entities.sessions).map((session) => ({
      id: session.id,
      label: session.title === "" ? session.id : session.title,
    }));
    sources.push({ id: "sessions", title: config.palette.sessionsTitle, items: sessions });
  }
  if (config.palette.settings) {
    const settings = SETTINGS.definitions.map((definition) => ({
      id: definition.id,
      label: definition.ui.label,
      description: `${definition.ui.tab} / ${definition.ui.group}`,
      keywords: `${definition.id} ${definition.description}`,
    }));
    sources.push({ id: "settings", title: config.palette.settingsTitle, items: settings });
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
  else void actions.run(item.id);
}

function Palette({
  open,
  actions,
  client,
}: {
  readonly open: Store<boolean>;
  readonly actions: ActionRegistry;
  readonly client: ClientStore;
}): ReactElement | null {
  const { config } = useEnvironment();
  const isOpen = useStore(open, (value) => value);
  if (!isOpen) return null;
  return (
    <CommandPalette
      isOpen
      onOpenChange={(next) => open.set(next)}
      title={config.palette.title}
      placeholder={config.palette.placeholder}
      maxResults={config.palette.maxResults}
      sources={paletteSources(config, actions, client)}
      onAction={(item, source) => choose(item, source, actions, client)}
    />
  );
}

/** The command palette over actions, sessions and settings; `palette.open` shows it. */
export const paletteFeature: Feature = {
  id: "palette",
  install({ slots, actions, client }) {
    const open = createStore(false);
    slots.declare("palette", () => <Palette open={open} actions={actions} client={client} />);
    return actions.provide({
      id: PALETTE_OPEN,
      title: "Command palette",
      run: () => open.set(true),
    });
  },
};
