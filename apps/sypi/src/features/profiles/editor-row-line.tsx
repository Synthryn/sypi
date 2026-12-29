import type { ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { ListRow } from "../../ui/list.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import type { EditorPage } from "./editor-page.ts";
import { linkText, type Row } from "./editor-rows.ts";

/** One editable setting of the selected profile: its label, value and where the value comes from. */
export function RowLine({
  page,
  row,
  index,
  selected,
  refocus,
}: {
  readonly page: EditorPage;
  readonly row: Row;
  readonly index: number;
  readonly selected: boolean;
  /** Keys and typing go on in the page's field after a press on the row. */
  readonly refocus: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  const { columns } = useRenderContext().viewport;
  const width = `${Math.min(text.labelWidth, Math.floor(columns * 0.55))}ch`;
  return (
    <ListRow
      plain="inset"
      tight={columns < config.responsive.narrowColumns}
      title={row.label}
      testId={`profile-editor-row-${testIdKey(row.id)}`}
      selected={selected}
      tabStop={false}
      // At press start, not release: a key typed while the pointer is down already belongs to this row.
      onPressStart={() => {
        page.selectRow(index);
        refocus();
      }}
      // The grants row only opens another view, so a tap opens it: a phone has no Enter to follow the tap with.
      onPress={() => {
        refocus();
        if (row.kind === "grants") void page.enter();
      }}
    >
      <span className="text-primary">{selected ? theme.icons.prompt : " "}</span>
      <span className="text-subtle shrink-0 truncate" style={{ width }}>
        {row.label}
      </span>
      <span className="text-ink flex-1 min-w-0 truncate">{row.value}</span>
      {row.link !== undefined && row.kind !== "link" && (
        <span className="text-subtle">{linkText(row.link, text)}</span>
      )}
    </ListRow>
  );
}
