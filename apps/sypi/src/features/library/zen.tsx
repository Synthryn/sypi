import { useCallback, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fieldEdit } from "../../ui/index.ts";
import { matchesChord } from "../composer/model.ts";
import { PageField } from "../page-field.tsx";
import { DeleteConfirm } from "./delete-view.tsx";
import { windowOf } from "./order.ts";
import { SavedList, previewRows } from "./saved-view.tsx";
import type { Library } from "./types.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** Rows the page spends besides the list: title, rule, search, summary, caps, rule, hint and the shell's status line. */
const CHROME_ROWS = 9;
const cap = "shrink-0 whitespace-pre";

/**
 * Zen's session library: a plain list under a one-line summary, with New, Admissions, Find and
 * Delete as small caps. State, keys and actions are the Full page's own (`Library`).
 */
export function ZenLibraryView({
  library,
  onPack,
  onNew,
}: {
  readonly library: Library;
  readonly onPack: () => Promise<void>;
  readonly onNew: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const { rows: screenRows } = useRenderContext().viewport;
  const state = useStore(library.state, (s) => s);
  const list = library.visible(state);
  const renaming = state.renaming !== undefined;
  const saved = state.saved;
  const deleting = state.deleting;
  const notice = state.notice ?? saved?.notice;
  const footer =
    notice ??
    (saved !== undefined
      ? ui.hintsRecorded
      : state.marked.size > 0
        ? fill(ui.hintsMarked, { count: state.marked.size })
        : ui.hintsZen);
  const field = useRef<DirectHandle>(null);
  useEffect(() => field.current?.focus(), [renaming]);
  const refocus = useCallback(() => field.current?.focus(), []);
  const rows = Math.max(1, screenRows - CHROME_ROWS);
  const previewing = state.peek === true && saved === undefined;
  useEffect(() => {
    if (previewing && state.selected !== undefined) void library.loadPreview(state.selected);
  }, [library, previewing, state.selected, state.status]);

  const onKeyDown = (event: KeyEvent): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (fieldEdit(event)) return event.stopPropagation();
    const plain = event.modifiers.length === 0;
    const enterOrEscape = plain && (event.key === "Escape" || event.key === "Enter");
    if (saved !== undefined) {
      if (plain && event.key === "Escape") {
        consume();
        library.back();
      } else if (plain && event.key === "Enter") {
        consume();
        void library.activate();
      } else if (plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        consume();
        library.move(event.key === "ArrowDown" ? 1 : -1);
      } else if (plain && event.key === "PageDown") {
        consume();
        void library.moreSaved();
      } else if (ui.keyPreview !== "" && matchesChord(event, ui.keyPreview)) {
        consume();
        void library.previewSaved();
      }
      return;
    }
    if (deleting !== undefined || renaming) {
      if (!enterOrEscape) return;
      consume();
      if (deleting !== undefined) {
        if (event.key === "Enter") void library.confirmDelete();
        else library.cancelDelete();
      } else if (event.key === "Enter") void library.commitRename();
      else library.cancelRename();
      return;
    }
    const chords: readonly [string, () => void][] = [
      [ui.keyPin, () => void library.togglePin()],
      [ui.keyArchive, () => void library.toggleArchive()],
      [ui.keyDelete, () => void library.requestDelete()],
      [ui.keyDeleteAll, () => library.requestDeleteAll()],
      [ui.keyPack, () => void onPack()],
      [ui.keyRename, () => library.startRename()],
      [ui.keySort, () => library.toggleOrder()],
      [ui.keyScope, () => library.toggleScope()],
      [ui.keyMark, () => library.toggleMark()],
      [ui.keyMarkAll, () => library.markAll()],
      [ui.keyPreview, () => library.togglePreview(previewing)],
      [ui.keyAdmissions, () => void library.openAdmissions()],
      [ui.keySearch, () => library.startSearch()],
    ];
    const chord = chords.find(([keys]) => keys !== "" && matchesChord(event, keys));
    if (chord !== undefined) {
      consume();
      chord[1]();
    } else if (plain && event.key === "Escape") {
      consume();
      if (state.confirming === undefined) library.close();
      else library.select(state.selected ?? state.confirming);
    } else if (plain && event.key === "Enter") {
      consume();
      void library.activate();
    } else if (plain && event.key === "Tab") {
      consume();
      library.cycleView();
    } else if (plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      consume();
      library.move(event.key === "ArrowDown" ? 1 : -1);
    } else if (plain && (event.key === "PageDown" || event.key === "PageUp")) {
      consume();
      library.move((event.key === "PageDown" ? 1 : -1) * Math.max(1, rows));
    }
  };

  const fit = Math.max(1, rows - (saved === undefined ? 0 : previewRows(saved)));
  const at = Math.max(
    0,
    list.findIndex((session) => session.id === state.selected),
  );
  const [first, end] = windowOf(
    list.map(() => 1),
    at,
    fit,
  );
  const total = state.sessions.filter(
    (session) =>
      library.inScope(session, state) &&
      (state.view === "all" || session.archived === (state.view === "archived")),
  ).length;
  const summary = fill(ui.summary, {
    shown: list.length,
    total,
    view: { active: ui.active, archived: ui.archivedView, all: ui.all }[state.view],
    order: state.order === "recent" ? ui.recent : ui.byTitle,
    scope: state.scope === "profile" ? ui.scopeProfile : ui.scopeAll,
  });
  const isLoading = state.filtering || state.status === "loading";
  const empty = list.length === 0 && saved === undefined;
  const emptyText = isLoading
    ? state.filtering
      ? ui.filtering
      : ui.loading
    : state.status === "unavailable"
      ? ui.unavailable
      : state.query.trim() === "" && total === 0
        ? ui.noSessionsTitle
        : ui.noMatches;
  const pick = (run: () => void) => () => {
    run();
    refocus();
  };
  const checks = config.ask;

  return (
    <div
      data-testid="library-zen"
      className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}
    >
      <div className="flex flex-row shrink-0 px-1">
        <span className="text-accent">{ui.title}</span>
        <span className="flex-1 min-w-0 truncate whitespace-pre">
          {`  ${saved === undefined ? state.sessions.length : library.savedHeading()}`}
          {renaming ? `  ${ui.renaming}` : ""}
        </span>
        <span className="shrink-0 text-subtle" onClick={() => library.close()}>
          esc close
        </span>
      </div>
      <div className="border-b border-hair shrink-0" />
      <div className="flex flex-row shrink-0">
        <PageField
          testId="library-search"
          fieldRef={field}
          fieldKey={renaming ? "rename" : saved === undefined ? "search" : saved.kind}
          rows={1}
          icon={renaming ? "prompt" : "search"}
          fill="bg-canvas"
          pad="px-1"
          placeholder={
            renaming || saved?.kind === "admissions"
              ? ""
              : saved?.kind === "messages"
                ? ui.searchPlaceholder
                : ui.placeholder
          }
          value={
            renaming ? (state.renaming ?? "") : saved === undefined ? state.query : saved.query
          }
          onChange={(value) =>
            renaming
              ? library.setRenameText(value)
              : saved?.kind === "admissions"
                ? undefined
                : library.setQuery(value)
          }
          onKeyDown={onKeyDown}
        />
      </div>
      {saved === undefined && (
        <span className="px-2 truncate shrink-0 whitespace-pre text-subtle">{summary}</span>
      )}
      <div className="flex flex-col flex-1 min-h-0" style={{ minHeight: `${rows}rem` }}>
        {saved !== undefined ? (
          <SavedList view={saved} fit={fit} />
        ) : (
          <>
            {empty && <span className="px-1 text-subtle">{emptyText}</span>}
            {list.slice(first, end).map((session, offset) => {
              const chosen = session.id === state.selected;
              const marked = state.marked.has(session.id);
              const marks = [
                session.pinned ? ui.pinned : "",
                session.archived ? ui.archived : "",
                session.profileDeleted ? ui.profileDeletedMark : "",
              ].filter((mark) => mark !== "");
              return (
                <div
                  key={session.id}
                  data-testid={`library-row-${first + offset}`}
                  className={`flex flex-row px-1 whitespace-pre ${chosen ? "bg-selected" : ""}`}
                  onClick={pick(() => library.select(session.id))}
                >
                  <span className="text-subtle">{`${chosen ? "\u25b8" : " "} ${marked ? checks.checkOn : checks.checkOff} `}</span>
                  <span className="flex-1 min-w-0 truncate">{session.title ?? ui.untitled}</span>
                  <span className="shrink-0 text-subtle">
                    {marks.join(` ${config.ui.hintSeparator} `)}
                  </span>
                </div>
              );
            })}
          </>
        )}
      </div>
      {saved === undefined && (
        <div className="flex flex-row shrink-0 gap-x-1 px-1 whitespace-pre">
          <button
            data-testid="library-new"
            className={`${cap} bg-raised text-ink`}
            onClick={onNew}
          >{` ${ui.capNew} `}</button>
          <button
            data-testid="library-admissions"
            className={`${cap} bg-raised text-ink`}
            onClick={pick(() => void library.openAdmissions())}
          >{` ${ui.capAdmissions} `}</button>
          <button
            data-testid="library-find"
            className={`${cap} bg-raised text-ink`}
            onClick={pick(() => library.startSearch())}
          >{` ${ui.capFind} `}</button>
          <button
            data-testid="library-delete"
            className={`${cap} bg-danger/20 text-danger`}
            onClick={pick(() => void library.requestDelete())}
          >{` ${ui.capDelete} `}</button>
        </div>
      )}
      <div className="border-t border-hair shrink-0" />
      <div className="flex flex-col shrink-0 px-1">
        <span className={`truncate whitespace-pre ${theme.typography.footnote}`}>
          {footer.replaceAll("  ", ` ${config.ui.hintSeparator} `)}
        </span>
      </div>
      {deleting !== undefined && <DeleteConfirm {...{ library, state, ui, refocus }} />}
    </div>
  );
}
