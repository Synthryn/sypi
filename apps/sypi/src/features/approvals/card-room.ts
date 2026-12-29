import type { ApprovalChoice } from "../../runtime/control.ts";
import { BRACKET_CELLS, useNoColor } from "../../ui/no-color.ts";
import { regionsFor } from "../../shell/regions.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";

type Fit = (
  choices: readonly (readonly [ApprovalChoice, ...unknown[]])[],
  label: (choice: ApprovalChoice) => string,
  fullCommand: boolean,
) => boolean;

/**
 * The columns left to the page (the window's, less the sidebars docked beside it), and whether the
 * answers fit side by side there. Each takes its label and 4 cells of key cap, plus brackets under
 * NO_COLOR; the card keeps 7 of border, padding and page margin. Only a full command's card is
 * measured in colour: under NO_COLOR a row that no longer fits would wrap "Allow once" apart.
 */
export function useCardRoom(
  app: AppStore,
  columns: number,
  rows: number,
): { room: number; fit: Fit } {
  const { config } = useEnvironment();
  const focusMode = useStore(app, (state) => state.focus === true);
  const prefs = useStore(app, (state) => state.sidebars);
  const docked = regionsFor(
    config.layout,
    columns,
    rows,
    focusMode,
    prefs,
    config.ui.mode === "zen",
  );
  const room =
    columns -
    (docked.left ? config.layout.leftSidebarWidth : 0) -
    (docked.right ? config.layout.rightSidebarWidth : 0);
  const noColor = useNoColor();
  const pad = noColor ? 4 + BRACKET_CELLS : 4;
  const fit: Fit = (choices, label, fullCommand) =>
    (!fullCommand && !noColor) ||
    room >= choices.reduce((sum, [choice]) => sum + label(choice).length + pad, 7);
  return { room, fit };
}
