import { createContext, type ReactElement, type ReactNode } from "react";
import { ChoiceControl } from "./controls.tsx";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";

/** Draws a run of ●/○ buttons as a choice list; undefined where buttons have no live handle. */
export const MarkedRun = createContext<
  ((run: readonly PublicClientNode[]) => ReactNode) | undefined
>(undefined);

/** Whether a button's label starts with a selection mark (a plugin's way to draw a pick list). */
export const isMarked = (node: PublicClientNode): boolean =>
  node.kind === "button" && /^[●○◉◯]/u.test(node.label.trim());

/** A run of two or more marked buttons is a selection list. */
export const markedRun = (run: readonly PublicClientNode[]): boolean =>
  run.length > 1 && run.every(isMarked);

/** The label without its mark, and whether the mark says selected. */
export const unmarked = (label: string): { readonly text: string; readonly on: boolean } => {
  const trimmed = label.trim();
  return { text: trimmed.slice(1).trim(), on: /^[●◉]/u.test(trimmed) };
};

/** The run as a choice list: a press on a row presses that button. */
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
  const rows = run.map((button) => ({
    id: button.nodeId,
    ...unmarked(button.kind === "button" ? button.label : ""),
  }));
  return (
    <ChoiceControl
      label=""
      options={rows.map((row) => ({ id: row.id, label: row.text }))}
      selectedId={rows.find((row) => row.on)?.id ?? null}
      mark={mark}
      disabled={disabled}
      onPick={onPick}
    />
  );
}
