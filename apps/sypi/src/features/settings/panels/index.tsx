import type { ReactElement } from "react";
import { useNarrow } from "../../../shell/responsive.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { PanelButton } from "./frame.tsx";
import { createKeymapPanel } from "./keymap.tsx";
import { createStatuslinePanel } from "./statusline.tsx";
import { createThemesPanel } from "./themes.tsx";
import type { Panel, PanelContext } from "./types.ts";

export type { Panel, PanelContext } from "./types.ts";

export interface Panels {
  readonly all: readonly Panel[];
  /** Show the panel in front of the settings list. */
  open(panel: Panel): void;
  dispose(): void;
}

/** The editors of the settings page: status line, themes and appearance, key bindings. */
export function createPanels(ctx: PanelContext): Panels {
  const themes = createThemesPanel(ctx);
  return {
    all: [createStatuslinePanel(ctx), themes.panel, createKeymapPanel(ctx)],
    open(panel) {
      panel.enter();
      ctx.page.openPanel(panel.id);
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
    <div className="flex flex-row flex-wrap gap-x-2 px-2">
      {panels.all
        .filter((panel) => panel.tab === tab)
        .map((panel) => (
          <PanelButton
            key={panel.id}
            label={narrow ? panel.title(config) : `${panel.title(config)} (${panel.chord(config)})`}
            onClick={() => panels.open(panel)}
          />
        ))}
    </div>
  );
}
