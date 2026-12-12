import { useContext, useEffect, useRef, type ReactElement } from "react";
import type { DirectHandle } from "sytui";
import type { ExternalItem } from "../../runtime/profile-transfer.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Refocus, Reveal } from "../../ui/page-focus.ts";
import { rowsOf, type Flow } from "./flow.ts";
import { itemsUnder, PROJECT_FOLDER, type ImportRow } from "./import-tree.ts";
import type { OnboardingPage } from "./page.ts";

/** The words and marks of an import tree; each page that shows one keeps them as its settings. */
export interface TreeText {
  readonly picked: string;
  readonly unpicked: string;
  readonly somePicked: string;
  readonly blocked: string;
  readonly open: string;
  readonly closed: string;
  readonly everything: string;
  readonly project: string;
  /** "Load more", with `{count}` the children not shown yet. */
  readonly loadMore: string;
  readonly kind: Readonly<Record<ExternalItem["kind"], string>>;
}

/** What a row does when pressed, and what the tree's rows and buttons are called in tests. */
export interface TreeActions {
  readonly testId: string;
  /** A click on a folder row. */
  readonly open: (at: number) => void;
  /** A click on any other row. */
  readonly pick: (at: number) => void;
  readonly more: (at: number) => void;
}

/** All of them picked, some, or none: the mark of a row standing for several items. */
function markOf(items: readonly ExternalItem[], picked: readonly string[], text: TreeText): string {
  const takeable = items.filter((item) => item.blocked === undefined);
  const on = takeable.filter((item) => picked.includes(item.id)).length;
  if (takeable.length === 0) return text.blocked;
  return on === 0 ? text.unpicked : on === takeable.length ? text.picked : text.somePicked;
}

/** A row's mark, name and note. */
const line = (
  marks: readonly string[],
  label: string,
  note: string,
  warn = false,
): readonly ReactElement[] => [
  <span key="mark" className="shrink-0 text-accent">
    {marks.join(" ")}
  </span>,
  <span key="label" className="shrink-0 max-w-full truncate text-ink">
    {label}
  </span>,
  <span key="note" className={`flex-1 min-w-0 truncate ${warn ? "text-warning" : "text-subtle"}`}>
    {note}
  </span>,
];

/** One row of the tree; the highlighted one scrolls into view. */
function TreeRow({
  row,
  at,
  here,
  picked,
  text,
  actions,
}: {
  readonly row: ImportRow;
  readonly at: number;
  readonly here: boolean;
  readonly picked: readonly string[];
  readonly text: TreeText;
  readonly actions: TreeActions;
}): ReactElement {
  const reveal = useContext(Reveal);
  // A click must hand the keys back to the page, or Enter would press the clicked row again.
  const refocus = useContext(Refocus);
  const node = useRef<DirectHandle>(null);
  useEffect(() => {
    if (here && node.current !== null) reveal(node.current);
  }, [here, reveal]);
  const indent = row.kind === "all" ? 0 : row.depth * 2;
  const cells =
    row.kind === "all"
      ? line([markOf(row.items, picked, text)], text.everything, `${row.items.length}`)
      : row.kind === "folder"
        ? line(
            [row.open ? text.open : text.closed, markOf(itemsUnder(row.folder), picked, text)],
            row.folder.key === PROJECT_FOLDER ? text.project : row.folder.label,
            `${itemsUnder(row.folder).length}`,
          )
        : row.kind === "item"
          ? line(
              [
                row.item.blocked !== undefined
                  ? text.blocked
                  : picked.includes(row.item.id)
                    ? text.picked
                    : text.unpicked,
              ],
              row.item.label,
              row.item.blocked ?? text.kind[row.item.kind],
              row.item.blocked !== undefined,
            )
          : [
              <Button
                key="more"
                testId={`${actions.testId}-more-${at}`}
                size="compact"
                variant="secondary"
                label={fill(text.loadMore, { count: row.left })}
                onPress={() => {
                  actions.more(at);
                  refocus();
                }}
              />,
            ];
  return (
    <div
      ref={node}
      data-testid={`${actions.testId}-row-${at}`}
      className={`flex flex-row gap-1 px-1 rounded-row ${here ? "bg-selected" : "hover:bg-raised"}`}
      // A pointer handler, not `onClick`: a clickable row takes focus, so Tab would stop on rows that
      // show no ring, and the arrows already move through them from the key field.
      onPointerDown={() => {
        if (row.kind === "folder") actions.open(at);
        else if (row.kind !== "more") actions.pick(at);
        refocus();
      }}
    >
      {indent > 0 && <span className="shrink-0" style={{ width: `${indent}ch` }} />}
      {cells}
    </div>
  );
}

/**
 * What other tools left on this machine as a file tree: open folders, pick items, load long
 * folders a page at a time. `from` is the index of the first of `rows` when a page shows a window.
 */
export function TreeList({
  rows,
  from = 0,
  cursor,
  picked,
  text,
  actions,
}: {
  readonly rows: readonly ImportRow[];
  readonly from?: number;
  readonly cursor: number;
  readonly picked: readonly string[];
  readonly text: TreeText;
  readonly actions: TreeActions;
}): ReactElement {
  return (
    <div className="flex flex-col shrink-0 py-row-1 bg-surface rounded-card">
      {rows.map((row, n) => (
        <TreeRow
          key={
            row.kind === "item"
              ? row.item.id
              : `${row.kind}:${"folder" in row ? row.folder.key : ""}`
          }
          row={row}
          at={from + n}
          here={from + n === cursor}
          picked={picked}
          text={text}
          actions={actions}
        />
      ))}
    </div>
  );
}

/** The import step's tree, in the onboarding's words. */
export function ImportTree({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement | null {
  const { config } = useEnvironment();
  if (flow.preview !== undefined) return null;
  const words = config.onboarding.text;
  if (flow.found === undefined)
    return <span className="text-subtle text-center break-words">{words["importScanning"]}</span>;
  const rows = rowsOf(flow, config.onboarding.foundRows);
  if (rows.length === 0)
    return <span className="text-subtle text-center break-words">{words["importNoneFound"]}</span>;
  const tag = (key: string): string => words[key] ?? "";
  return (
    <TreeList
      rows={rows}
      cursor={flow.cursor}
      picked={flow.picked}
      text={{
        picked: tag("importPicked"),
        unpicked: tag("importUnpicked"),
        somePicked: tag("importSomePicked"),
        blocked: tag("importBlocked"),
        open: tag("importOpen"),
        closed: tag("importClosed"),
        everything: tag("importEverything"),
        project: tag("importProject"),
        loadMore: tag("importLoadMore"),
        kind: {
          skill: tag("importKindSkill"),
          mcp: tag("importKindMcp"),
          instructions: tag("importKindInstructions"),
        },
      }}
      actions={{
        testId: "onboarding-import",
        open: (at) => page.openRow(at),
        pick: (at) => page.togglePick(at),
        more: (at) => page.loadMore(at),
      }}
    />
  );
}
