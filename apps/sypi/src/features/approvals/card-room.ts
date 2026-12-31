import { useRenderContext } from "@synthryn/sytui";
import type { ApprovalChoice } from "../../runtime/control.ts";
import { useNoColor } from "../../ui/no-color.ts";
import { regionsFor } from "../../shell/regions.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { cells } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";

type Fit = (
  choices: readonly (readonly [ApprovalChoice, ...unknown[]])[],
  label: (choice: ApprovalChoice) => string,
  fullCommand: boolean,
) => boolean;

/**
 * The columns left to the page (the window's, less the sidebars docked beside it), and whether the
 * answers fit side by side there. Each takes its label and 4 cells of padding, under NO_COLOR 4 more
 * for the gaps and the menu beside them; the card keeps 7 of border, padding and page margin. Only a
 * full command's card is measured in colour: under NO_COLOR a row that no longer fits would wrap
 * "Allow once" apart.
 */
export function useCardRoom(app: AppStore): { room: number; fit: Fit } {
  const { config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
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
  const pad = noColor ? 8 : 4;
  const fit: Fit = (choices, label, fullCommand) =>
    (!fullCommand && !noColor) ||
    room >= choices.reduce((sum, [choice]) => sum + label(choice).length + pad, 7);
  return { room, fit };
}

/**
 * What the title row of a card `room` columns wide has to cut (a long tool name, the end of a deep
 * path), for its body to say in full; "" when all of it fits. A narrow card gives the file a row.
 */
export function cutName(
  room: number,
  title: string,
  change:
    | {
        readonly file: string;
        readonly narrow: boolean;
        readonly added: number;
        readonly removed: number;
      }
    | undefined,
  chips: readonly string[],
): string {
  const { file, narrow } = change ?? { file: "", narrow: false };
  // The card's border, padding and margin, and the icon before the title; then what stands at its end.
  const taken = [...chips, ...(change ? [`+${change.added} -${change.removed}`] : [])].reduce(
    (sum, text) => sum + cells(text) + 4,
    14,
  );
  const head = narrow ? [title] : [title, file];
  return [
    ...(head.reduce((sum, text) => sum + cells(text), taken) > room ? head : []),
    ...(narrow && cells(file) > room - 6 ? [file] : []),
  ]
    .filter((text) => text !== "")
    .join(" ");
}
