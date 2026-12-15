import { useEffect, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Button,
  Card,
  EmptyState,
  IconButton,
  ListRow,
  SearchField,
  SectionHeader,
  useMetrics,
} from "../../ui/index.ts";
import { windowOf } from "../library/order.ts";
import { ModalSheet } from "../modal-sheet.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import type { Explorer, ExplorerState } from "./model.ts";
import type { Row } from "./tree.ts";

const ASCII_ONLY = /^[\x20-\x7e]*$/u;

const MARKS: Readonly<
  Record<string, { letter: string; symbol: string; ascii: string; tone: string }>
> = {
  M: { letter: "M", symbol: "\u25cf", ascii: "*", tone: "text-warning" },
  A: { letter: "A", symbol: "+", ascii: "+", tone: "text-success" },
  "?": { letter: "?", symbol: "?", ascii: "?", tone: "text-success" },
  D: { letter: "D", symbol: "\u2212", ascii: "-", tone: "text-danger" },
  R: { letter: "R", symbol: "\u2192", ascii: ">", tone: "text-info" },
  U: { letter: "U", symbol: "!", ascii: "!", tone: "text-danger" },
};

const asciiSafe = (text: string, ascii: boolean): string =>
  ascii
    ? text
        .replaceAll("\u2026", "...")
        .replaceAll("\u25b4", "^")
        .replaceAll("\u25be", "v")
        .replaceAll("\u00b7", "-")
    : text;

/** Rows the sheet's title, filter, summary, file card and padding take away from the window. */
const SHEET_CHROME_ROWS = 16;
/** The same for the sidebar's heading, filter and summary. */
const SIDEBAR_CHROME_ROWS = 10;

/** One tree row: caret or marker column, the name indented by depth, git and agent marks at the end. */
function TreeRow({
  row,
  index,
  state,
  explorer,
}: {
  readonly row: Row;
  readonly index: number;
  readonly state: ExplorerState;
  readonly explorer: Explorer;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.explorer;
  const ascii = config.appearance.ascii;
  const indent = (ascii ? " " : "\u00a0").repeat(row.depth * 2);
  if (row.left > 0)
    return (
      <span className="px-2 text-subtle truncate">
        {indent}
        {asciiSafe(fill(ui.moreHere, { n: row.left }), ascii)}
      </span>
    );
  const mark = ui.markers ? state.marks.get(row.id) : undefined;
  const look = mark === undefined ? undefined : MARKS[mark];
  const inside = !mark && row.dir && ui.markers && state.dirty.has(row.id);
  const byAgent =
    ui.highlightAgent &&
    ui.agentGlyph !== "" &&
    (state.agent.has(row.id) || state.agentDirs.has(row.id));
  const openGlyph =
    ascii && !ASCII_ONLY.test(ui.openGlyph) ? theme.icons.chevronDown : ui.openGlyph;
  const closedGlyph =
    ascii && !ASCII_ONLY.test(ui.closedGlyph) ? theme.icons.chevronRight : ui.closedGlyph;
  const agentGlyph = ascii && !ASCII_ONLY.test(ui.agentGlyph) ? "*" : ui.agentGlyph;
  return (
    <ListRow
      title={`${indent}${row.name}${row.dir ? "/" : ""}`}
      leading={<span>{row.dir ? (row.open ? openGlyph : closedGlyph) : " "}</span>}
      accessory={
        <>
          {byAgent && <span className="text-accent">{agentGlyph}</span>}
          {look !== undefined && (
            <span className={look.tone}>
              {ui.markerStyle === "letters" ? look.letter : ascii ? look.ascii : look.symbol}
            </span>
          )}
          {inside && <span className="text-subtle">{ascii ? "*" : "\u2022"}</span>}
        </>
      }
      selected={index === state.cursor || row.id === state.selected}
      dense
      tabStop={false}
      onPress={() => explorer.activate(index)}
    />
  );
}

/** What the selected file offers: attach to the message, open in the editor, show its review, copy. */
function FileCard({
  path,
  explorer,
}: {
  readonly path: string;
  readonly explorer: Explorer;
}): ReactElement {
  const { config } = useEnvironment();
  const copy = useCopy();
  const ui = config.explorer;
  return (
    <Card>
      <SectionHeader title={path} />
      <div className="flex flex-row flex-wrap gap-1 pt-1">
        <Button
          icon="attach"
          iconOnly={false}
          label={ui.attach}
          onPress={() => explorer.attach(path)}
        />
        <Button icon="edit" iconOnly={false} label={ui.open} onPress={() => explorer.edit(path)} />
        {explorer.reviewable(path) && (
          <Button
            icon="branch"
            iconOnly={false}
            label={ui.review}
            onPress={() => explorer.review(path)}
          />
        )}
        <Button icon="copy" iconOnly={false} label={ui.copy} onPress={() => copy(path)} />
      </div>
    </Card>
  );
}

/**
 * The tree itself, shared by the sheet and the sidebar: heading with refresh and collapse, the
 * filter, one line of summary, the selected file's actions and a window of rows that follows the
 * cursor. Up, Down, Home and End move it; Enter, Right and Left open, select and step out.
 */
function Tree({
  explorer,
  chromeRows,
  fit,
  onEscape,
  autoFocus,
  heading,
}: {
  readonly explorer: Explorer;
  readonly chromeRows: number;
  /** Most rows the list may draw, from the settings. */
  readonly fit: number;
  readonly onEscape: () => void;
  readonly autoFocus: boolean;
  /** Whether the tree names itself (the sidebar); the sheet's frame already does. */
  readonly heading: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const metrics = useMetrics();
  const { rows: screen } = useRenderContext().viewport;
  const state = useStore(explorer.state, (s) => s);
  const ui = config.explorer;
  const ascii = config.appearance.ascii;
  useEffect(() => explorer.watch(), [explorer]);
  const rowRows = metrics.touch ? metrics.buttonRows : 1;
  const room = Math.max(rowRows, Math.min(fit, screen - chromeRows - (state.selected ? 6 : 0)));
  const [first, end] = windowOf(
    state.rows.map(() => rowRows),
    state.cursor,
    room,
  );
  const searching = state.filter !== "";
  const summary = [
    searching
      ? fill(ui.matches, { n: `${state.rows.length}${state.capped ? "+" : ""}` })
      : fill(ui.summary, { root: state.root }),
    ...(ui.markers && state.inRepo
      ? [state.marks.size === 0 ? ui.clean : fill(ui.changed, { n: state.marks.size })]
      : []),
  ].join(ascii ? "  -  " : "  \u00b7  ");
  // The filter box and the container around it both see a key typed in the box: the box's
  // handler stops it, so each key acts once; keys from a pressed row reach the container.
  const onKeyDown = (event: {
    key: string;
    modifiers: readonly string[];
    preventDefault(): void;
    stopPropagation(): void;
  }): void => {
    if (event.modifiers.length > 0) return;
    if (event.key === "Escape") onEscape();
    else if (!explorer.key(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div className="flex flex-col gap-1" onKeyDown={onKeyDown}>
      <div className="flex flex-row items-center">
        <span
          className={`flex-1 min-w-0 truncate px-1 ${theme.typography.body} ${theme.typography.strong} text-ink`}
        >
          {heading ? ui.title : summary}
        </span>
        <IconButton
          icon="refresh"
          variant="quiet"
          size="compact"
          label={ui.refresh}
          onPress={() => explorer.refresh()}
        />
        {!searching && (
          <IconButton
            icon="up"
            variant="quiet"
            size="compact"
            label={ui.collapse}
            onPress={() => explorer.collapseAll()}
          />
        )}
      </div>
      {heading && <span className="truncate px-1 text-subtle">{summary}</span>}
      <SearchField
        label={ui.placeholder}
        placeholder={ui.placeholder}
        value={state.filter}
        onChange={(text) => explorer.setFilter(text)}
        autoFocus={autoFocus}
        onKeyDown={onKeyDown}
      />
      {state.selected !== undefined && <FileCard path={state.selected} explorer={explorer} />}
      <div className="flex flex-col">
        {state.rows.length === 0 && (
          <EmptyState
            icon="workspace"
            title={searching ? fill(ui.noMatch, { filter: state.filter }) : ui.empty}
          />
        )}
        {first > 0 && (
          <ListRow
            title={asciiSafe(fill(ui.above, { n: first }), ascii)}
            dense
            tabStop={false}
            onPress={() => explorer.key("Home")}
          />
        )}
        {state.rows.slice(first, end).map((row, at) => (
          <TreeRow key={row.id} row={row} index={first + at} state={state} explorer={explorer} />
        ))}
        {end < state.rows.length && (
          <ListRow
            title={asciiSafe(fill(ui.below, { n: state.rows.length - end }), ascii)}
            dense
            tabStop={false}
            onPress={() => explorer.key("End")}
          />
        )}
      </div>
    </div>
  );
}

/** `/files`: the tree in a sheet over the conversation (fullscreen on a phone). */
export function ExplorerSheet({ explorer }: { readonly explorer: Explorer }): ReactElement | null {
  const { config } = useEnvironment();
  const open = useStore(explorer.sheet, (value) => value);
  if (!open) return null;
  const ui = config.explorer;
  const close = (): void => explorer.sheet.set(false);
  return (
    <ModalSheet label={ui.title} title={ui.title} onClose={close} width={ui.width}>
      <Tree
        explorer={explorer}
        chromeRows={SHEET_CHROME_ROWS}
        fit={Number.MAX_SAFE_INTEGER}
        onEscape={close}
        autoFocus
        heading={false}
      />
    </ModalSheet>
  );
}

/** The tree as a left-sidebar module; Escape hands the keyboard back to the message box. */
export function ExplorerSidebar({
  explorer,
  leave,
}: {
  readonly explorer: Explorer;
  readonly leave: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <div className={`flex flex-col px-1 ${theme.typography.chrome}`}>
      <Card>
        <Tree
          explorer={explorer}
          chromeRows={SIDEBAR_CHROME_ROWS}
          fit={config.explorer.rowsShown}
          onEscape={leave}
          autoFocus={false}
          heading
        />
      </Card>
    </div>
  );
}
