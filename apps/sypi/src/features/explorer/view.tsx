import { useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, VirtualFeed, type VirtualFeedHandle } from "@synthryn/sytui";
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
import { SearchSheet } from "../../ui/search-sheet.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import type { Explorer, ExplorerState } from "./model.ts";
import type { Row } from "./tree.ts";

/** Rows of the window the sheet's frame, title, field and summary take from its list. */
const SHEET_ROWS = 14;
/** Rows the selected file's card takes. */
const FILE_CARD_ROWS = 5;
/** Pages of rows kept drawn above and below the visible ones: each drawn row costs about half a megabyte. */
const OVERSCAN = 0.25;

/** More new rows than this at once (a filter, a big folder) start the list afresh. */
const GROWTH_KEPT = 40;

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
          {byAgent && <span className="text-primary">{agentGlyph}</span>}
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
      reveal={false}
      tabStop={false}
      onPress={() => explorer.activate(index)}
    />
  );
}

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

interface TreeKey {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation?(): void;
}

/**
 * The tree's keys: Up, Down, Home and End move the cursor; Enter, Right and Left open, select and
 * step out; Escape leaves. A handled key stops, so the filter box and the container around it,
 * which both see a key typed in the box, act on it once.
 */
function treeKeys(explorer: Explorer, onEscape: () => void): (event: TreeKey) => void {
  return (event) => {
    if (event.modifiers.length > 0) return;
    if (event.key === "Escape") onEscape();
    else if (!explorer.key(event.key)) return;
    event.preventDefault();
    event.stopPropagation?.();
  };
}

/**
 * The tree itself, shared by the sheet and the sidebar: heading with refresh and collapse, the
 * filter (unless the sheet pins it), one line of summary, the selected file's actions and a
 * list that draws only the rows in view and follows the cursor.
 */
function Tree({
  explorer,
  fit,
  onEscape,
  heading,
}: {
  readonly explorer: Explorer;
  /** Most rows the list shows before it scrolls, from the settings. */
  readonly fit: number;
  readonly onEscape: () => void;
  /** Whether the tree names itself and holds its own filter (the sidebar); the sheet's frame
   * already names it and pins the filter. */
  readonly heading: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const metrics = useMetrics();
  const state = useStore(explorer.state, (s) => s);
  const ui = config.explorer;
  const ascii = config.appearance.ascii;
  useEffect(() => explorer.watch(), [explorer]);
  const rowRows = metrics.touch ? metrics.buttonRows : 1;
  const searching = state.filter !== "";
  const searched = state.pending
    ? ui.searching
    : fill(state.rows.length === 1 && !state.capped ? ui.match : ui.matches, {
        n: `${state.rows.length}${state.capped ? "+" : ""}`,
      });
  const feed = useRef<VirtualFeedHandle>(null);
  // A feed that shows the end of its list mounts every row added after it, so a short tree that becomes a
  // long one would draw thousands of rows for a moment.
  const grown = useRef({ count: 0, generation: 0 });
  if (state.rows.length > grown.current.count + GROWTH_KEPT) grown.current.generation++;
  grown.current.count = state.rows.length;
  const feedKey = grown.current.generation;
  // Follows the cursor and a new filter only: a refresh must not take the list from where the wheel left it.
  useEffect(() => {
    feed.current?.scrollToIndex(state.cursor, "nearest");
  }, [state.cursor, state.filter, state.pending, feedKey]);
  const summary = [
    ...(searching
      ? [searched]
      : [state.pending ? ui.loading : fill(ui.summary, { root: state.root })]),
    ...(state.noStatus && ui.markers ? [ui.noStatus] : []),
    ...(!searching && state.capped ? [ui.cut] : []),
    ...(ui.markers && state.inRepo && !state.noStatus
      ? [state.marks.size === 0 ? ui.clean : fill(ui.changed, { n: state.marks.size })]
      : []),
  ].join(ascii ? "  -  " : "  \u00b7  ");
  const onKeyDown = treeKeys(explorer, onEscape);
  return (
    <div className="flex flex-col shrink min-h-0 gap-1" onKeyDown={onKeyDown}>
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
      {heading && (
        <SearchField
          label={ui.placeholder}
          placeholder={ui.placeholder}
          value={state.filter}
          onChange={(text) => explorer.setFilter(text)}
          onKeyDown={onKeyDown}
        />
      )}
      {state.selected !== undefined && <FileCard path={state.selected} explorer={explorer} />}
      {state.rows.length > 0 ? (
        <div
          className="flex flex-col shrink-0"
          style={{ height: `${Math.min(state.rows.length, Math.max(1, fit)) * rowRows}rem` }}
        >
          <VirtualFeed
            key={feedKey}
            ref={feed}
            items={state.rows}
            getKey={(row) => (row.left > 0 ? `${row.id}\0left` : row.id)}
            renderItem={(row, index) => (
              <TreeRow row={row} index={index} state={state} explorer={explorer} />
            )}
            initialPosition="head"
            followTail={false}
            overscan={OVERSCAN}
            // More than fit: a feed whose first rows only just fill it has nothing to scroll, and mounts no more.
            initialItems={Math.ceil(fit * 1.5)}
            estimatedItemHeight={rowRows}
            className="flex flex-col flex-1 min-w-0 min-h-0"
          />
        </div>
      ) : (
        !state.pending && (
          <EmptyState
            icon="workspace"
            title={searching ? fill(ui.noMatch, { filter: state.filter }) : ui.empty}
          />
        )
      )}
    </div>
  );
}

/** `/files`: the tree in a sheet over the conversation (fullscreen on a phone). */
export function ExplorerSheet({ explorer }: { readonly explorer: Explorer }): ReactElement | null {
  const { config } = useEnvironment();
  const metrics = useMetrics();
  const { rows } = useRenderContext().viewport;
  const open = useStore(explorer.sheet, (value) => value);
  const carded = useStore(explorer.state, (state) => state.selected !== undefined);
  const filter = useStore(explorer.state, (state) => state.filter);
  if (!open) return null;
  const ui = config.explorer;
  const close = (): void => explorer.sheet.set(false);
  const room = rows - SHEET_ROWS - (carded ? FILE_CARD_ROWS : 0);
  const fit = Math.max(3, Math.floor(room / (metrics.touch ? metrics.buttonRows : 1)));
  return (
    <SearchSheet
      label={ui.title}
      title={ui.title}
      onClose={close}
      width={ui.width}
      search={{
        label: ui.placeholder,
        placeholder: ui.placeholder,
        value: filter,
        onChange: (text) => explorer.setFilter(text),
        onKeyDown: treeKeys(explorer, close),
        onEscape: close,
      }}
    >
      <Tree explorer={explorer} fit={fit} onEscape={close} heading={false} />
    </SearchSheet>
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
        <Tree explorer={explorer} fit={config.explorer.rowsShown} onEscape={leave} heading />
      </Card>
    </div>
  );
}
