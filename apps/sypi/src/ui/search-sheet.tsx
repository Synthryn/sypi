import { useRef, type ReactElement, type ReactNode } from "react";
import { Autocomplete, type DirectHandle, type KeyboardEvent } from "@synthryn/sytui";
import { ModalSheet, scrollKey, type SheetKeyEvent } from "../features/modal-sheet.tsx";
import { SearchField } from "./list.tsx";
import { useSearchRows } from "./search-rows.ts";

/** The search field of a `SearchSheet`. */
export interface SheetSearch {
  readonly label: string;
  readonly placeholder?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly testId?: string;
  /** Sees every key before the field does (arrows moving a highlight, Enter choosing it). */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  /** Esc closes the sheet at once, even with text in the field (the default unless `onKeyDown` steers). */
  readonly onEscape?: () => void;
}

/** Rows of a sheet of fixed height that the field and its spacing take from the results. */
export const fieldChromeRows = (fieldRows: 1 | 2 | 3): number =>
  fieldRows === 1 ? 1 : fieldRows + (fieldRows === 2 ? 1 : 2);

/**
 * Every modal with a search bar: the sheet's title, the search field pinned under it and the
 * results scrolling below. The field's spacing is the sheet's, so none of them differ. Unless the
 * view steers the keys itself (`search.onKeyDown` or `onKeyDown`), the arrow and page keys scroll
 * the results and Enter does nothing. `autocomplete` ties the field to a `ListBox` in the results.
 */
export function SearchSheet({
  label,
  title,
  onClose,
  width,
  height,
  footer,
  testId,
  fit,
  spotlight,
  search,
  onKeyDown,
  autocomplete = false,
  children,
}: {
  readonly label: string;
  readonly title: string;
  readonly onClose: () => void;
  readonly width: number;
  /** Rows of the sheet below its title, the field and its blank rows included; the results take the rest. */
  readonly height?: number;
  readonly footer?: ReactNode;
  readonly testId?: string;
  readonly fit?: boolean;
  readonly spotlight?: { readonly top: number };
  readonly search: SheetSearch;
  readonly onKeyDown?: (event: SheetKeyEvent) => void;
  readonly autocomplete?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const results = useRef<DirectHandle>(null);
  const fieldRows = useSearchRows();
  const scrolls = (event: SheetKeyEvent): void => {
    if (scrollKey(results.current, event.key)) event.preventDefault();
    else if (event.key === "Enter") event.preventDefault();
  };
  const keys = onKeyDown ?? (search.onKeyDown === undefined ? scrolls : undefined);
  const escape = search.onEscape ?? (search.onKeyDown === undefined ? onClose : undefined);
  const sheet = (
    <ModalSheet
      label={label}
      title={title}
      onClose={onClose}
      width={width}
      scrollRef={results}
      pinned={
        <SearchField
          label={search.label}
          value={search.value}
          onChange={search.onChange}
          autoFocus
          {...(escape === undefined ? {} : { onEscape: escape })}
          {...(search.placeholder === undefined ? {} : { placeholder: search.placeholder })}
          {...(search.testId === undefined ? {} : { testId: search.testId })}
          {...(search.onKeyDown === undefined ? {} : { onKeyDown: search.onKeyDown })}
        />
      }
      {...(height === undefined ? {} : { height: height - fieldChromeRows(fieldRows) })}
      {...(footer === undefined ? {} : { footer })}
      {...(testId === undefined ? {} : { testId })}
      {...(fit === undefined ? {} : { fit })}
      {...(spotlight === undefined ? {} : { spotlight })}
      {...(keys === undefined ? {} : { onKeyDown: keys })}
    >
      {children}
    </ModalSheet>
  );
  return autocomplete ? (
    <Autocomplete
      filter={null}
      inputValue={search.value}
      onInputChange={search.onChange}
      autoFocusFirst
    >
      {sheet}
    </Autocomplete>
  ) : (
    sheet
  );
}
