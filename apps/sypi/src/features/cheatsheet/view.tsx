import { useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { List } from "../../ui/list-item.tsx";
import { ListRow } from "../../ui/list.tsx";
import { SearchSheet } from "../../ui/search-sheet.tsx";
import { sections, type Section } from "./model.ts";

function Group({ section }: { readonly section: Section }): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      <span className={theme.typography.footnote}>{section.title}</span>
      <List box divided>
        {section.entries.map((entry) => (
          <ListRow
            key={entry.id}
            plain="inset"
            title={entry.title}
            shortcut={entry.keys.length === 0 ? config.cheatsheet.unbound : entry.keys.join(" / ")}
          />
        ))}
      </List>
    </div>
  );
}

/** Rows of the sheet at most, and the rows its title and border take off the body. */
const SHEET_ROWS = 31;
const FRAME_ROWS = 3;

/** The searchable keyboard shortcut sheet over the live actions; `onClose` dismisses. */
export function CheatsheetView({
  actions,
  onClose,
}: {
  readonly actions: ActionRegistry;
  readonly onClose: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const { columns: cells, rows } = useRenderContext().viewport;
  const [query, setQuery] = useState("");
  const sheet = config.cheatsheet;
  const width = Math.min(sheet.width, cells - 2);
  const list = sections(
    actions.list(),
    config.actions,
    { sheet, slashPrefix: config.composer.slashPrefix },
    query,
  );
  // The sheet is a fixed size: the window less a margin, at most `SHEET_ROWS` tall.
  const height = Math.min(rows - 5, SHEET_ROWS) - FRAME_ROWS;
  return (
    <SearchSheet
      label={sheet.title}
      title={sheet.title}
      onClose={onClose}
      width={width}
      height={height}
      search={{
        label: sheet.title,
        placeholder: sheet.placeholder,
        value: query,
        onChange: setQuery,
      }}
    >
      <div className="flex flex-col gap-1">
        {list.length === 0 && <span className="text-subtle">{sheet.emptyLabel}</span>}
        {list.map((section) => (
          <Group key={section.area} section={section} />
        ))}
      </div>
    </SearchSheet>
  );
}
