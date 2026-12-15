import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { EmptyState, ErrorState, List, ListItem, Loading, Skeleton } from "../../ui/index.ts";
import type { SavedView } from "./recorded.ts";

/** Rows under the list that the metadata preview takes: its lines plus a rule. */
export const previewRows = (view: SavedView): number =>
  view.previewing === undefined ? 0 : (view.previews[view.previewing]?.length ?? 1);

/** The saved admission browser or the saved-message search results, `fit` rows of them. */
export function SavedList({
  view,
  fit,
}: {
  readonly view: SavedView;
  readonly fit: number;
}): ReactElement {
  const { config } = useEnvironment();
  const ui = config.library;
  const first = Math.min(
    Math.max(0, view.selected - fit + 1),
    Math.max(0, view.items.length - fit),
  );
  const shown = view.items.slice(first, first + fit);
  const emptyTitle =
    view.kind === "admissions"
      ? ui.admissionsEmpty
      : view.query.trim() === ""
        ? ui.searchPlaceholder
        : ui.searchEmpty;
  const lines = view.previewing === undefined ? undefined : view.previews[view.previewing];
  return (
    <div className="flex flex-col flex-1 min-h-0">
      {shown.length === 0 && view.status === "loading" && (
        <div className="px-2">
          <Loading label={ui.loading} />
          <Skeleton rows={3} />
        </div>
      )}
      {shown.length === 0 && view.status === "failed" && (
        <ErrorState title={view.notice ?? ui.unavailable} />
      )}
      {shown.length === 0 && view.status !== "loading" && view.status !== "failed" && (
        <EmptyState icon="search" title={emptyTitle} />
      )}
      {shown.length > 0 && (
        <List>
          {shown.map((item, at) => {
            const selected = first + at === view.selected;
            return (
              <ListItem
                key={item.key}
                title={item.line}
                selected={selected}
                testId={`library-saved-${first + at}`}
              />
            );
          })}
        </List>
      )}
      {view.previewing !== undefined && (
        <div className="flex flex-col px-2 bg-surface">
          {lines === null || lines === undefined ? (
            <span className="text-subtle">{ui.previewUnavailable}</span>
          ) : (
            lines.map((line) => (
              <span key={line} className="text-subtle">
                {line}
              </span>
            ))
          )}
        </div>
      )}
    </div>
  );
}
