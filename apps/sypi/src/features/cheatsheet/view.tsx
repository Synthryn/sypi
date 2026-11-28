import { useEffect, useRef, useState, type ReactElement } from "react";
import { Dialog, Modal, ModalOverlay, TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../ui.tsx";
import { columns, sections, type Entry, type Section } from "./model.ts";

const CLIP = "overflow-hidden whitespace-nowrap text-ellipsis";

function Row({
  entry,
  stacked,
  slashWidth,
  width,
}: {
  readonly entry: Entry;
  readonly stacked: boolean;
  /** Cells of the slash-name column, so the names line up down a column. */
  readonly slashWidth: number;
  /** Cells the row has. */
  readonly width: number;
}): ReactElement {
  const { theme } = useEnvironment();
  const keys = entry.keys.join("  ");
  const slash = entry.slash.join(" ");
  // A row whose name would be cut by its keys drops them under it, as a narrow column does.
  const crowded = entry.title.length + keys.length + slashWidth + 6 > width;
  const chips =
    keys === "" ? null : (
      <span className={`shrink-0 px-1 bg-raised text-accent ${theme.radius.control}`}>{keys}</span>
    );
  return stacked || crowded ? (
    <div className="flex flex-col">
      <span className={`text-ink ${CLIP}`}>{entry.title}</span>
      <div className="flex flex-row gap-2 pl-2">
        {chips}
        {slash !== "" && <span className="shrink-0 text-subtle">{slash}</span>}
      </div>
    </div>
  ) : (
    <div className="flex flex-row items-center gap-2">
      <span className={`flex-1 min-w-0 text-ink ${CLIP}`}>{entry.title}</span>
      <span className={`shrink-0 text-subtle ${CLIP}`} style={{ width: `${slashWidth}ch` }}>
        {slash}
      </span>
      <div className="flex flex-row justify-end shrink-0" style={{ minWidth: "8ch" }}>
        {chips}
      </div>
    </div>
  );
}

function Group({
  section,
  stacked,
  slashWidth,
  width,
}: {
  readonly section: Section;
  readonly stacked: boolean;
  readonly slashWidth: number;
  readonly width: number;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      <span className={`text-accent ${theme.typography.strong}`}>{section.title}</span>
      {section.entries.map((entry) => (
        <Row key={entry.id} entry={entry} stacked={stacked} slashWidth={slashWidth} width={width} />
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
  const { theme, config } = useEnvironment();
  const { columns: cells, rows } = useRenderContext().viewport;
  const [query, setQuery] = useState("");
  const field = useRef<DirectHandle>(null);
  const body = useRef<DirectHandle>(null);
  useEffect(() => field.current?.focus(), []);
  const sheet = config.cheatsheet;
  const width = Math.min(sheet.width, cells - 4);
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
  const scroll = (key: string): void => {
    const box = body.current;
    const at = box?.getScroll();
    const rect = box?.getRect();
    if (!box || !at || !rect) return;
    const page = Math.max(1, rect.height - 1);
    const step =
      key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : key === "PageDown" ? page : -page;
    box.scrollTo(Math.max(0, at.offset.row + step), { smooth: false });
  };
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && onClose()}>
      <Modal className={`bg-surface border border-border ${theme.radius.dialog}`}>
        <Dialog
          aria-label={sheet.title}
          className={`flex flex-col gap-1 px-3 py-1 ${theme.typography.body}`}
          style={{ width: `${width}ch` }}
        >
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {sheet.title}
          </span>
          <div className={`px-2 bg-raised ${theme.radius.control}`} style={{ height: "1rem" }}>
            <TextArea
              ref={field}
              className="h-full w-full text-ink"
              placeholder={sheet.placeholder}
              value={query}
              onChange={setQuery}
              onKeyDown={(event) => {
                const key = event.key;
                if (key === "Escape") onClose();
                else if (key === "Enter") event.preventDefault();
                else if (["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(key)) {
                  event.preventDefault();
                  scroll(key);
                }
              }}
            />
          </div>
          <div
            ref={body}
            className="flex flex-row gap-3 overflow-y-auto"
            style={{ maxHeight: `${Math.max(4, rows - 10)}rem` }}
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
                        width={columnWidth}
                      />
                    ))}
                  </div>
                ),
            )}
          </div>
          <div className="flex flex-row gap-2">
            <Button onClick={onRebind}>{sheet.rebindLabel}</Button>
            <Button onClick={onClose}>{sheet.closeLabel}</Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
