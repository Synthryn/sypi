import { useState, type ReactElement } from "react";
import {
  Autocomplete,
  Group,
  Header,
  Input,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  SearchField,
  useRenderContext,
  type CommandPaletteItem,
} from "sytui";
import { useNarrow } from "../../shell/responsive.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { IconId } from "../../theme/tokens.ts";
import { clip } from "../../text/graphemes.ts";
import { Icon } from "../../ui/icon.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { ModalSheet, useFullscreen } from "../modal-sheet.tsx";
import { rank } from "./scopes.ts";

/** Columns of the search box a placeholder cannot use: the sheet padding, borders and the search icon. */
const SEARCH_CHROME = 9;

/** An entry of the palette; `icon` is the glyph in the column before its label. */
export interface PaletteItem extends CommandPaletteItem {
  readonly icon?: IconId;
}

/** A group of entries: a list, or a function of the query that answers for itself. */
export interface PaletteSource {
  readonly id: string;
  readonly title?: string;
  readonly items: readonly PaletteItem[] | ((query: string) => readonly PaletteItem[]);
}

interface Result {
  readonly key: string;
  readonly item: PaletteItem;
  readonly source: PaletteSource;
}

/** The entries of `sources` for `query`, in groups by title, at most `max` in all. */
function grouped(
  sources: readonly PaletteSource[],
  query: string,
  max: number,
): readonly { readonly title: string; readonly results: readonly Result[] }[] {
  const byTitle = new Map<string, Result[]>();
  let count = 0;
  for (const source of sources) {
    const found =
      typeof source.items === "function" ? source.items(query) : rank(source.items, query);
    for (const item of found) {
      if (count >= max) break;
      const title = item.group ?? source.title ?? "";
      const list = byTitle.get(title) ?? [];
      byTitle.set(title, list);
      list.push({ key: `${source.id.length}:${source.id}:${item.id}`, item, source });
      count += 1;
    }
  }
  return [...byTitle].map(([title, results]) => ({ title, results }));
}

/**
 * The searchable list sheet (command palette, model picker): the kit's sheet around a search field
 * with a search icon and rows that carry a command icon, the name, details and the shortcut as a
 * footnote. Enter runs the first entry; arrows move; Esc, the close icon or the scrim close it.
 */
export function PaletteSheet({
  title,
  placeholder,
  sources,
  maxResults = 100,
  emptyLabel,
  hints = "",
  width,
  detailsWidth = 0,
  closeOnAction = true,
  onAction,
  onClose,
}: {
  readonly title: string;
  readonly placeholder: string;
  readonly sources: readonly PaletteSource[];
  readonly maxResults?: number;
  readonly emptyLabel: string;
  readonly hints?: string;
  readonly width: number;
  /** Cells of a column for each entry's details on a window that is not narrow; 0 puts them under the name. */
  readonly detailsWidth?: number;
  readonly closeOnAction?: boolean;
  readonly onAction: (item: PaletteItem, source: PaletteSource) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  const metrics = useMetrics();
  const narrow = useNarrow();
  const { rows, columns } = useRenderContext().viewport;
  const fullscreen = useFullscreen();
  // The field shows no ellipsis of its own: a placeholder wider than the box is cut here.
  const room = (fullscreen ? columns : Math.min(width, columns - 2)) - SEARCH_CHROME;
  const aside = detailsWidth > 0 && !narrow;
  const [query, setQuery] = useState("");
  const groups = grouped(sources, query, maxResults);
  const results = groups.flatMap((group) => group.results);
  const run = (result: Result | undefined): void => {
    if (result === undefined || result.item.isDisabled === true) return;
    onAction(result.item, result.source);
    if (closeOnAction) onClose();
  };
  // Rows are as tall as a tap target on a touch window; dense on a desktop.
  const tall = metrics.touch ? "py-[16px]" : "";
  const row = ({ key, item }: Result): ReactElement => (
    <ListBoxItem
      key={key}
      id={key}
      textValue={item.label}
      aria-label={item.label}
      {...(item.isDisabled === true ? { isDisabled: true } : {})}
      className={`flex flex-row items-center gap-2 px-2 ${tall} ${theme.radius.control} text-ink data-[hovered]:bg-raised data-[focus-visible]:bg-selected data-[disabled]:text-subtle`}
    >
      <div className="flex flex-row w-[2ch] shrink-0 justify-center text-subtle">
        {item.icon === undefined ? null : <Icon name={item.icon} />}
      </div>
      <div className="flex flex-col flex-1 min-w-0">
        <span className={aside ? "break-words" : "truncate"}>{item.label}</span>
        {item.description === undefined || aside ? null : (
          <span className={`truncate ${theme.typography.footnote}`}>{item.description}</span>
        )}
      </div>
      {item.description === undefined || !aside ? null : (
        <span
          className={`shrink-0 truncate ${theme.typography.footnote}`}
          style={{ width: `${detailsWidth}ch` }}
        >
          {item.description}
        </span>
      )}
      {item.owner === undefined || metrics.touch ? null : (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{item.owner}</span>
      )}
      {item.shortcut === undefined || narrow ? null : (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{item.shortcut}</span>
      )}
    </ListBoxItem>
  );
  return (
    <ModalSheet label={title} title={title} onClose={onClose} width={width}>
      <div
        className="flex flex-col gap-1"
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.modifiers.length > 0 || event.defaultPrevented) return;
          event.preventDefault();
          run(results.find((result) => result.item.isDisabled !== true));
        }}
      >
        <Autocomplete filter={null} inputValue={query} onInputChange={setQuery} autoFocusFirst>
          <SearchField
            aria-label={title}
            autoFocus
            className="flex flex-col w-full"
            // Esc closes the sheet at once; the field would clear its text first.
            onKeyDown={(event) => {
              if (event.key === "Escape") onClose();
            }}
          >
            <Group>
              <Icon name="search" className="text-subtle" />
              <Input placeholder={clip(placeholder, room)} />
            </Group>
          </SearchField>
          <ListBox
            aria-label={title}
            className="flex flex-col overflow-y-auto"
            style={{ maxHeight: `${Math.max(4, rows - (narrow ? 9 : 16))}rem` }}
            onAction={(key) => run(results.find((result) => result.key === String(key)))}
            renderEmptyState={() => <span className="px-2 text-subtle">{emptyLabel}</span>}
          >
            {groups.map((group) =>
              group.title === "" ? (
                group.results.map(row)
              ) : (
                <ListBoxSection key={group.title} id={group.title}>
                  <Header className={`px-2 pt-1 ${theme.typography.footnote}`}>
                    {group.title}
                  </Header>
                  {group.results.map(row)}
                </ListBoxSection>
              ),
            )}
          </ListBox>
        </Autocomplete>
        {hints === "" ? null : <span className={`px-2 ${theme.typography.footnote}`}>{hints}</span>}
      </div>
    </ModalSheet>
  );
}
