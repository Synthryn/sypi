import { useRef, useState, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Icon } from "../../ui/icon.tsx";
import { SearchField } from "../../ui/list.tsx";
import { actionIconId as actionIcon } from "../../actions/action-icons.ts";
import { ModalSheet, scrollKey } from "../modal-sheet.tsx";
import { columns, sections, type Entry, type Section } from "./model.ts";

const CLIP = "overflow-hidden whitespace-nowrap text-ellipsis";

/** One shortcut: the command's icon in a column of its own, its name, slash names and keys as footnotes. */
function Row({
  entry,
  stacked,
  slashWidth,
}: {
  readonly entry: Entry;
  readonly stacked: boolean;
  /** Cells of the slash-name column, so the names line up down a column. */
  readonly slashWidth: number;
}): ReactElement {
  const { theme } = useEnvironment();
  const keys = entry.keys.join("  ");
  const slash = entry.slash.join(" ");
  const icon = (
    <div className="flex flex-row w-[2ch] shrink-0 justify-center text-subtle">
      <Icon name={actionIcon(entry.icon)} />
    </div>
  );
  const keyText =
    keys === "" ? null : <span className={`shrink-0 ${theme.typography.footnote}`}>{keys}</span>;
  return stacked ? (
    <div className="flex flex-row gap-2">
      {icon}
      <div className="flex flex-col flex-1 min-w-0">
        <span className={`text-ink ${CLIP}`}>{entry.title}</span>
        <div className="flex flex-row gap-2 min-w-0">
          {keyText}
          {slash !== "" && (
            <span className={`min-w-0 ${theme.typography.footnote} ${CLIP}`}>{slash}</span>
          )}
        </div>
      </div>
    </div>
  ) : (
    <div className="flex flex-row items-center gap-2">
      {icon}
      <span className={`flex-1 min-w-0 text-ink ${CLIP}`}>{entry.title}</span>
      <span
        className={`shrink-0 ${theme.typography.footnote} ${CLIP}`}
        style={{ width: `${slashWidth}ch` }}
      >
        {slash}
      </span>
      <div className="flex flex-row justify-end shrink-0" style={{ minWidth: "8ch" }}>
        {keyText}
      </div>
    </div>
  );
}

function Group({
  section,
  stacked,
  slashWidth,
}: {
  readonly section: Section;
  readonly stacked: boolean;
  readonly slashWidth: number;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      <span className={`pb-0 text-ink ${theme.typography.headline}`}>{section.title}</span>
      {section.entries.map((entry) => (
        <Row key={entry.id} entry={entry} stacked={stacked} slashWidth={slashWidth} />
      ))}
    </div>
  );
}

/** The searchable keyboard shortcut sheet over the live actions; `onClose` dismisses, `onRebind` opens Settings. */
export function CheatsheetView({
  actions,
  onClose,
  onRebind,
}: {
  readonly actions: ActionRegistry;
  readonly onClose: () => void;
  readonly onRebind: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const { columns: cells, rows } = useRenderContext().viewport;
  const [query, setQuery] = useState("");
  const body = useRef<DirectHandle>(null);
  const sheet = config.cheatsheet;
  const width = Math.min(sheet.width, cells - 2);
  const wide = width >= sheet.twoColumnsFrom;
  const list = sections(
    actions.list(),
    config.actions,
    { sheet, slashPrefix: config.composer.slashPrefix },
    query,
  );
  const split = wide ? columns(list) : [list, []];
  const columnWidth = wide ? Math.floor((width - 6) / 2) : width - 4;
  const stacked = columnWidth < sheet.stackBelow;
  const slashWidth = Math.min(
    Math.max(0, ...list.flatMap((s) => s.entries.map((e) => e.slash.join(" ").length))),
    Math.floor(columnWidth / 4),
  );
  // Rows the list may take: the sheet's title, search, footer and padding take the rest.
  const room = Math.max(4, rows - 16);
  return (
    <ModalSheet
      label={sheet.title}
      title={sheet.title}
      onClose={onClose}
      width={width}
      footer={
        <Button label={sheet.rebindLabel} icon="settings" iconOnly={false} onPress={onRebind} />
      }
    >
      <div
        className="flex flex-col gap-1"
        onKeyDown={(event) => {
          if (scrollKey(body.current, event.key)) event.preventDefault();
          else if (event.key === "Enter") event.preventDefault();
        }}
      >
        <SearchField
          label={sheet.title}
          placeholder={sheet.placeholder}
          value={query}
          onChange={setQuery}
          autoFocus
          // Esc closes the sheet at once; the field would clear its text first.
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
          }}
        />
        <div
          ref={body}
          className="flex flex-row gap-3 overflow-y-auto"
          style={{ maxHeight: `${room}rem` }}
        >
          {list.length === 0 && <span className="text-subtle">{sheet.emptyLabel}</span>}
          {split.map(
            (column, at) =>
              column.length > 0 && (
                <div key={at} className="flex flex-col flex-1 min-w-0 gap-1">
                  {column.map((section) => (
                    <Group
                      key={section.area}
                      section={section}
                      stacked={stacked}
                      slashWidth={slashWidth}
                    />
                  ))}
                </div>
              ),
          )}
        </div>
      </div>
    </ModalSheet>
  );
}
