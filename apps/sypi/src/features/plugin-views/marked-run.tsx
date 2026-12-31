import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { ChoiceControl, iconOf } from "./controls.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { Segmented } from "../../ui/segmented.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Reveal } from "../../ui/page-focus.ts";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";

/** Draws a run of picking buttons (`selected` set, or ●/○ labels) as a choice; undefined where buttons have no live handle. */
export const MarkedRun = createContext<
  ((run: readonly PublicClientNode[]) => ReactNode) | undefined
>(undefined);

/** A button that says whether it is the picked one of its run. One that approves is always a button. */
const isPick = (node: PublicClientNode): boolean =>
  node.kind === "button" && node.selected !== undefined && node.approves !== true;

/** Up to this many short options sit in one segmented control; more, or longer ones, are listed. */
const TAB_OPTIONS = 6;
const TAB_WIDTH = 24;

/** Whether a button's label starts with a selection mark (the older way to draw a pick list). */
const isMarked = (node: PublicClientNode): boolean =>
  node.kind === "button" && node.approves !== true && /^[●○◉◯]/u.test(node.label.trim());

/** A run of two or more picking buttons is a selection list. */
export const markedRun = (run: readonly PublicClientNode[]): boolean =>
  run.length > 1 && run.every((node) => isPick(node) || isMarked(node));

/** The label without its mark, and whether the mark says selected. */
export const unmarked = (label: string): { readonly text: string; readonly on: boolean } => {
  const trimmed = label.trim();
  return { text: trimmed.slice(1).trim(), on: /^[●◉]/u.test(trimmed) };
};

const rowOf = (
  button: PublicClientNode,
): { id: string; text: string; on: boolean; icon?: string } => {
  if (button.kind !== "button") return { id: button.nodeId, text: "", on: false };
  const icon = button.icon === undefined ? {} : { icon: button.icon };
  return button.selected === undefined
    ? { id: button.nodeId, ...unmarked(button.label), ...icon }
    : { id: button.nodeId, text: button.label, on: button.selected, ...icon };
};

/** The run as a choice: a press on a segment (or a row) presses that button. */
export function MarkedChoice({
  run,
  mark,
  disabled,
  onPick,
}: {
  readonly run: readonly PublicClientNode[];
  readonly mark: string;
  readonly disabled: boolean;
  readonly onPick: (nodeId: string) => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const reveal = useContext(Reveal);
  const rows = run.map(rowOf);
  const selectedId = rows.find((row) => row.on)?.id ?? null;
  const tabs =
    run.every(isPick) &&
    rows.length <= TAB_OPTIONS &&
    rows.every((row) => row.text.length <= TAB_WIDTH);
  if (!tabs)
    return (
      <ChoiceControl
        label=""
        options={rows.map((row) => ({ id: row.id, label: row.text }))}
        selectedId={selectedId}
        mark={mark}
        disabled={disabled}
        onPick={onPick}
      />
    );
  // Tabs and short pick lists: one segmented control that wraps onto more lines on a narrow window.
  if (disabled)
    return (
      <div className={`flex flex-row flex-wrap items-center ${theme.spacing[config.density].gap}`}>
        {rows.map((row) => {
          const glyph = iconOf(row.icon);
          return (
            <Chip
              key={row.id}
              text={row.text}
              tone={row.on ? "accent" : "neutral"}
              {...(glyph === undefined ? {} : { icon: glyph })}
            />
          );
        })}
      </div>
    );
  return (
    <div onFocus={(event) => reveal(event.target)}>
      <Segmented
        label=""
        sunk
        value={selectedId ?? ""}
        segments={rows.map((row) => {
          const glyph = iconOf(row.icon);
          return {
            id: row.id,
            label: row.text,
            ...(glyph === undefined ? {} : { icon: glyph }),
          };
        })}
        onChange={onPick}
      />
    </div>
  );
}
