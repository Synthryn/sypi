import { useRef, useState, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { SearchField } from "../../ui/list.tsx";
import { px } from "../../ui/space.ts";
import { ModalSheet, scrollKey, scrolled } from "../modal-sheet.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { ZenCheatsheetView } from "./zen.tsx";
import { sections, type Entry, type Section } from "./model.ts";

/** One shortcut: its name at the left, its keys at the right. */
function Row({ entry, last }: { readonly entry: Entry; readonly last: boolean }): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      className={`flex flex-row items-center gap-2 py-0 ${px(1)} ${last ? "" : "border-b border-hair"}`}
    >
      <span className="flex-1 min-w-0 text-ink break-words">{entry.title}</span>
      <span className={`shrink-0 text-right ${theme.typography.footnote}`}>
        {entry.keys.join(" / ")}
      </span>
    </div>
  );
}

function Group({ section }: { readonly section: Section }): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      <span className={theme.typography.footnote}>{section.title}</span>
      <div className="flex flex-col rounded-dialog border border-hair">
        {section.entries.map((entry, at) => (
          <Row key={entry.id} entry={entry} last={at === section.entries.length - 1} />
        ))}
      </div>
    </div>
  );
}

/** The searchable keyboard shortcut sheet over the live actions; `onClose` dismisses. */
export function CheatsheetView(props: {
  readonly actions: ActionRegistry;
  readonly onClose: () => void;
}): ReactElement {
  const zen = useUiMode() === "zen";
  return zen ? <ZenCheatsheetView {...props} /> : <FullCheatsheetView {...props} />;
}

/** Rows of the sheet at most, and the rows its title, search gap and padding take off the body. */
const SHEET_ROWS = 31;
const FRAME_ROWS = 5;

function FullCheatsheetView({
  actions,
  onClose,
}: {
  readonly actions: ActionRegistry;
  readonly onClose: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const { columns: cells, rows } = useRenderContext().viewport;
  const [query, setQuery] = useState("");
  const body = useRef<DirectHandle>(null);
  const sheet = config.cheatsheet;
  const width = Math.min(sheet.width, cells - 2);
  // The sheet lists keys only; commands without one live in the palette.
  const list = sections(
    actions.list(),
    config.actions,
    { sheet, slashPrefix: config.composer.slashPrefix },
    query,
  ).flatMap((section) => {
    const entries = section.entries.filter((entry) => entry.keys.length > 0);
    return entries.length === 0 ? [] : [{ ...section, entries }];
  });
  // The sheet is a fixed size: the window less a margin, at most `SHEET_ROWS` tall.
  const height = Math.min(rows - 5, SHEET_ROWS) - FRAME_ROWS;
  return (
    <ModalSheet
      label={sheet.title}
      title={sheet.title}
      onClose={onClose}
      width={width}
      hint="type to filter · esc close"
      height={height}
    >
      <div
        className="flex flex-col gap-1 h-full"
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
          onEscape={onClose}
        />
        <div
          ref={body}
          onScroll={() => scrolled(body.current)}
          className="flex flex-col gap-1 overflow-y-auto min-h-0 flex-1"
        >
          {list.length === 0 && <span className="text-subtle">{sheet.emptyLabel}</span>}
          {list.map((section) => (
            <Group key={section.area} section={section} />
          ))}
        </div>
      </div>
    </ModalSheet>
  );
}
