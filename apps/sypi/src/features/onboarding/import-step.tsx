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

const KIND: Readonly<Record<ExternalItem["kind"], string>> = {
  skill: "importKindSkill",
  mcp: "importKindMcp",
  instructions: "importKindInstructions",
};

/** All of them picked, some, or none: the mark of a row standing for several items. */
function markOf(items: readonly ExternalItem[], picked: readonly string[]): string {
  const takeable = items.filter((item) => item.blocked === undefined);
  const on = takeable.filter((item) => picked.includes(item.id)).length;
  if (takeable.length === 0) return "importBlocked";
  return on === 0 ? "importUnpicked" : on === takeable.length ? "importPicked" : "importSomePicked";
}

/** One row of the tree; the highlighted one scrolls into view. */
function TreeRow({
  row,
  at,
  flow,
  page,
}: {
  readonly row: ImportRow;
  readonly at: number;
  readonly flow: Flow;
  readonly page: OnboardingPage;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const reveal = useContext(Reveal);
  // A click must hand the keys back to the step, or Enter would press the clicked row again.
  const refocus = useContext(Refocus);
  const node = useRef<DirectHandle>(null);
  const here = at === flow.cursor;
  useEffect(() => {
    if (here && node.current !== null) reveal(node.current);
  }, [here, reveal]);
  const indent = row.kind === "all" ? 0 : row.depth * 2;
  const tag = (key: string): string => text[key] ?? "";
  const line = (
    marks: readonly string[],
    label: string,
    note: string,
    warn = false,
  ): readonly ReactElement[] => [
    <span key="mark" className="shrink-0 text-accent">
      {marks.map(tag).join(" ")}
    </span>,
    <span key="label" className="shrink-0 max-w-full truncate text-ink">
      {label}
    </span>,
    <span key="note" className={`flex-1 min-w-0 truncate ${warn ? "text-warning" : "text-subtle"}`}>
      {note}
    </span>,
  ];
  const cells =
    row.kind === "all"
      ? line([markOf(row.items, flow.picked)], tag("importEverything"), `${row.items.length}`)
      : row.kind === "folder"
        ? line(
            [row.open ? "importOpen" : "importClosed", markOf(itemsUnder(row.folder), flow.picked)],
            row.folder.key === PROJECT_FOLDER ? tag("importProject") : row.folder.label,
            `${itemsUnder(row.folder).length}`,
          )
        : row.kind === "item"
          ? line(
              [
                row.item.blocked !== undefined
                  ? "importBlocked"
                  : flow.picked.includes(row.item.id)
                    ? "importPicked"
                    : "importUnpicked",
              ],
              row.item.label,
              row.item.blocked ?? tag(KIND[row.item.kind]),
              row.item.blocked !== undefined,
            )
          : [
              <Button
                key="more"
                testId={`onboarding-import-more-${at}`}
                size="compact"
                variant="secondary"
                label={fill(tag("importLoadMore"), { count: row.left })}
                onPress={() => {
                  page.loadMore(at);
                  refocus();
                }}
              />,
            ];
  return (
    <div
      ref={node}
      data-testid={`onboarding-import-row-${at}`}
      className={`flex flex-row gap-1 px-1 rounded-row ${here ? "bg-selected" : "hover:bg-raised"}`}
      onClick={() => {
        if (row.kind === "folder") page.openRow(at);
        else if (row.kind !== "more") page.togglePick(at);
        refocus();
      }}
    >
      {indent > 0 && <span className="shrink-0" style={{ width: `${indent}ch` }} />}
      {cells}
    </div>
  );
}

/** What other tools left on this machine as a file tree: open folders, pick items, load long folders a page at a time. */
export function ImportTree({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement | null {
  const { config } = useEnvironment();
  if (flow.preview !== undefined || flow.found === undefined) return null;
  const rows = rowsOf(flow, config.onboarding.foundRows);
  if (rows.length === 0)
    return (
      <span className="text-subtle text-center break-words">
        {config.onboarding.text["importNoneFound"]}
      </span>
    );
  return (
    <div className="flex flex-col shrink-0 py-row-1 bg-surface rounded-card">
      {rows.map((row, at) => (
        <TreeRow
          key={
            row.kind === "item"
              ? row.item.id
              : `${row.kind}:${"folder" in row ? row.folder.key : ""}`
          }
          row={row}
          at={at}
          flow={flow}
          page={page}
        />
      ))}
    </div>
  );
}
