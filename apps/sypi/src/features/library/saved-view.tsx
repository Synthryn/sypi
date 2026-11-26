import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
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
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const first = Math.min(
    Math.max(0, view.selected - fit + 1),
    Math.max(0, view.items.length - fit),
  );
  const shown = view.items.slice(first, first + fit);
  const empty =
    view.status === "loading"
      ? ui.loading
      : view.status === "failed"
        ? (view.notice ?? "")
        : view.kind === "admissions"
          ? ui.admissionsEmpty
          : view.query.trim() === ""
            ? ui.searchPlaceholder
            : ui.searchEmpty;
  const lines = view.previewing === undefined ? undefined : view.previews[view.previewing];
  return (
    <div className="flex flex-col flex-1 min-h-0">
      {shown.length === 0 && <span className="px-2 text-subtle">{empty}</span>}
      {shown.map((item, at) => {
        const selected = first + at === view.selected;
        return (
          <div
            key={item.key}
            className={`flex flex-row gap-2 px-2 ${selected ? "bg-selected" : ""} ${theme.radius.control}`}
          >
            <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
            <span className={`flex-1 ${selected ? theme.typography.strong : ""} text-ink`}>
              {item.line}
            </span>
          </div>
        );
      })}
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
