import { useState, type ReactElement } from "react";
import type { LibraryConfig } from "../../config/domains/library.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { Button, Chip, IconButton, Kbd, Segmented, gap } from "../../ui/index.ts";
import { SelectionButtons } from "./delete-view.tsx";
import type { Library, LibraryState, LibraryView as LibraryViewFilter } from "./types.ts";

interface Parts {
  readonly library: Library;
  readonly state: LibraryState;
  readonly ui: LibraryConfig;
  /** Gives the keys back to the list after a button was pressed. */
  readonly refocus: () => void;
  /** The page's side padding class. */
  readonly pad: string;
}

/** The view tabs, the order button with its key, the scope chip, and the filter-syntax and more buttons. */
export function LibraryToolbar({
  library,
  state,
  ui,
  refocus,
  pad,
  list,
  previewShown,
}: Parts & {
  readonly list: readonly LibrarySession[];
  readonly previewShown: boolean;
}): ReactElement {
  const [syntax, setSyntax] = useState(false);
  const [more, setMore] = useState(false);
  const { theme } = useEnvironment();
  // Minimal monospace cells cannot fit the mock's single row: More and Filter syntax take a row of their own.
  const minimal = useUiMode() === "minimal";
  const order = state.order === "recent" ? ui.recent : ui.byTitle;
  const moreButton = (
    <Button
      testId="library-more"
      size="compact"
      variant="quiet"
      tabStop={false}
      icon="more"
      iconOnly={false}
      label={ui.moreLabel}
      onPress={() => {
        setMore((shown) => !shown);
        refocus();
      }}
    />
  );
  const filterButton = (
    <Button
      testId="library-filter-syntax"
      size="compact"
      variant="quiet"
      tabStop={false}
      label={ui.filterSyntax}
      onPress={() => {
        setSyntax((shown) => !shown);
        refocus();
      }}
    />
  );
  return (
    <>
      <div
        className={`flex flex-row items-center pt-row-1 ${minimal ? gap(0) : `flex-wrap ${gap(1)}`} ${pad}`}
      >
        <Segmented
          testId="library-view"
          label="View"
          compact
          value={state.view}
          segments={[
            { id: "active", label: ui.active },
            { id: "archived", label: ui.archivedView },
            { id: "all", label: ui.all },
          ]}
          onChange={(id) => {
            library.setView(id as LibraryViewFilter);
            refocus();
          }}
        />
        <Button
          testId="library-sort"
          size="compact"
          variant="quiet"
          tabStop={false}
          label={fill(ui.sortLabel, { order })}
          trailing={minimal ? undefined : <Kbd keys={ui.keySort} literal flat />}
          onPress={() => {
            library.toggleOrder();
            refocus();
          }}
        />
        {minimal && <Kbd keys={ui.keySort} literal flat />}
        <div className="flex shrink-0">
          <Chip
            icon="user"
            text={state.scope === "profile" ? ui.scopeProfile : ui.scopeAll}
            onPress={() => {
              library.toggleScope();
              refocus();
            }}
          />
        </div>
        {!minimal && (
          <>
            <div className="flex-1" />
            {filterButton}
            {moreButton}
          </>
        )}
      </div>
      {minimal && (
        <div className={`flex flex-row items-center ${pad}`}>
          {moreButton}
          <div className="flex-1" />
          {filterButton}
        </div>
      )}
      {syntax && (
        <span className={`${pad} pt-row-1 ${theme.typography.footnote}`}>
          {ui.filterSyntaxHelp}
        </span>
      )}
      {more && (
        <div className={`flex flex-row flex-wrap items-center ${gap(1)} ${pad}`}>
          <Button
            testId="library-search-saved"
            size="compact"
            variant="quiet"
            tabStop={false}
            label={ui.searchSavedLabel}
            onPress={() => {
              setMore(false);
              library.startSearch();
              refocus();
            }}
          />
          <IconButton
            testId="library-preview-toggle"
            icon="panels"
            variant="quiet"
            tabStop={false}
            label={ui.previewLabel}
            onPress={() => {
              library.togglePreview(previewShown);
              refocus();
            }}
          />
          <SelectionButtons {...{ library, state, ui, list, refocus }} />
        </div>
      )}
    </>
  );
}
