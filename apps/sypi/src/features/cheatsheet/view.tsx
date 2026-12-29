import { useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Kbd } from "../../ui/kbd.tsx";
import { List, ListHeading } from "../../ui/list-item.tsx";
import { ListRow } from "../../ui/list.tsx";
import { gap, gapY, px } from "../../ui/space.ts";
import { SearchSheet } from "../../ui/search-sheet.tsx";
import { sections, type Section } from "./model.ts";

function Group({ section }: { readonly section: Section }): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      <ListHeading flush>{section.title}</ListHeading>
      <List>
        {section.entries.map((entry) => (
          <ListRow
            key={entry.id}
            title={entry.title}
            accessory={
              entry.keys.length === 0 ? (
                <span className={`shrink-0 ${px(1)} ${theme.typography.footnote}`}>
                  {config.cheatsheet.unbound}
                </span>
              ) : (
                <div className={`flex flex-row shrink-0 ${gap(1)}`}>
                  {entry.keys.map((key) => (
                    <Kbd key={key} keys={key} literal flat />
                  ))}
                </div>
              )
            }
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
      <div className={`flex flex-col ${gapY(1)}`}>
        {list.length === 0 && <span className="text-subtle">{sheet.emptyLabel}</span>}
        {list.map((section) => (
          <Group key={section.area} section={section} />
        ))}
      </div>
    </SearchSheet>
  );
}
