import type { ReactElement } from "react";
import { useNarrow } from "../../../shell/responsive.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { ListRow } from "../../../ui/list.tsx";
import { Card } from "../../../ui/surfaces.tsx";
import { createKeymapPanel } from "./keymap.tsx";
import { createListPanel } from "./lists.tsx";
import { createStatuslinePanel } from "./statusline.tsx";
import { createThemesPanel } from "./themes.tsx";
import type { SettingDefinition } from "../../../config/registry.ts";
import type { Panel, PanelContext } from "./types.ts";

export type { PanelContext } from "./types.ts";

export interface Panels {
  readonly all: readonly Panel[];
  /** Show the panel in front of the settings list. */
  open(panel: Panel): void;
  /** Show the list or table editor of a setting that has one. */
  openEditor(definition: SettingDefinition): void;
  dispose(): void;
}

/** The editors of the settings page: status line, themes and appearance, key bindings. */
export function createPanels(ctx: PanelContext): Panels {
  const themes = createThemesPanel(ctx);
  const lists = createListPanel(ctx);
  return {
    all: [createStatuslinePanel(ctx), themes.panel, createKeymapPanel(ctx), lists.panel],
    open(panel) {
      panel.enter();
      ctx.page.openPanel(panel.id);
    },
    openEditor(definition) {
      lists.show(definition);
      this.open(lists.panel);
    },
    dispose: themes.dispose,
  };
}

/** The buttons a tab shows for its editors (the default of the tab's `settings.section.<tab>` slot). */
export function PanelButtons({
  panels,
  tab,
}: {
  readonly panels: Panels;
  readonly tab: string;
}): ReactElement {
  const { config } = useEnvironment();
  const narrow = useNarrow();
  return (
    <Card compact>
      {panels.all
        .filter((panel) => panel.tab === tab)
        .map((panel) => (
          <ListRow
            key={panel.id}
            icon="panels"
            tight
            title={panel.title(config)}
            {...(narrow ? {} : { shortcut: panel.chord(config) })}
            onPress={() => panels.open(panel)}
          />
        ))}
    </Card>
  );
}
