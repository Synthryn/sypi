import { useCallback, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fieldEdit, useRevealOnSelect } from "../../ui/index.ts";
import { ZenCap } from "../../ui/zen-cap.tsx";
import { matchesChord } from "../composer/model.ts";
import { PageField } from "../page-field.tsx";
import { DeleteConfirm } from "./delete-view.tsx";
import { drawn } from "./order.ts";
import { SavedList, previewRows } from "./saved-view.tsx";
import type { Library } from "./types.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** Rows the page spends besides the list (the saved list, which pages by rows, still needs them): title, rule, search, summary, caps, rule, hint and the shell's status line. */
const CHROME_ROWS = 9;

/**
 * Zen's session library: a plain list under a one-line summary, with New, Admissions, Find and
 * Delete as small caps. State, keys and actions are the Full page's own (`Library`).
 */
export function ZenLibraryView({
  library,
  onPack,
  onNew,
  client,
}: {
  readonly client: ClientStore;
  readonly library: Library;
  readonly onPack: () => Promise<void>;
  readonly onNew: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const { rows: screenRows } = useRenderContext().viewport;
  const state = useStore(library.state, (s) => s);
  const activeId = useStore(client, (s) => s.activeSessionId);
  const list = library.visible(state);
  const renaming = state.renaming !== undefined;
  const saved = state.saved;
  const deleting = state.deleting;
  const notice = state.notice ?? saved?.notice;
  const sep = ` ${config.ui.hintSeparator.trim()} `;
  const ascii = config.appearance.ascii;
  const raised = {
    fill: "bg-raised",
    ink: "text-ink",
    edge: "text-raised",
    ascii,
  };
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
  const scroller = useRef<DirectHandle>(null);
  const chosenRow = useRef<DirectHandle>(null);
  useRevealOnSelect(chosenRow, state.selected);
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
      library.move(
        (event.key === "PageDown" ? 1 : -1) *
          Math.max(1, scroller.current?.getRect()?.height ?? 10),
      );
    }
  };

  const [first, end] = drawn(
    Math.max(
      0,
      list.findIndex((session) => session.id === state.selected),
    ),
    list.length,
  );
  const fit = Math.max(
    1,
    screenRows - CHROME_ROWS - (saved === undefined ? 0 : previewRows(saved)),
  );
  const total = state.sessions.filter((session) => library.inScope(session, state)).length;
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
      <div className="flex flex-row shrink-0">
        <span className="font-bold text-accent">{ui.title}</span>
        <span className="flex-1 min-w-0 truncate whitespace-pre">
          {`  ${saved === undefined ? state.sessions.length : library.savedHeading()}`}
          {renaming ? `  ${ui.renaming}` : ""}
        </span>
        <span className="shrink-0 pr-col-4 text-subtle" onClick={() => library.close()}>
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
          pad="px-0"
          glyph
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
      <div ref={scroller} className="flex flex-col flex-1 min-h-0 overflow-y-auto">
        {saved !== undefined ? (
          <SavedList view={saved} fit={fit} />
        ) : (
          <>
            {empty && <span className="text-subtle">{emptyText}</span>}
            {list.slice(first, end).map((session, offset) => {
              const chosen = session.id === state.selected;
              const marked = state.marked.has(session.id);
              const current = session.id === activeId;
              const marks = [
                session.pinned ? ui.pinned : "",
                session.archived ? ui.archived : "",
                session.profileDeleted ? ui.profileDeletedMark : "",
                session.recovery ?? "",
              ].filter((mark) => mark !== "");
              return (
                <div
                  key={session.id}
                  {...(chosen ? { ref: chosenRow } : {})}
                  data-testid={`library-row-${first + offset}`}
                  className={`flex flex-row whitespace-pre -mx-col-1 px-col-1 ${chosen ? "bg-selected" : ""} ${current ? "text-accent" : ""}`}
                  onClick={pick(() => library.select(session.id))}
                >
                  <span className="text-accent">{chosen ? "\u25b8" : " "}</span>
                  <span className="text-subtle">{` ${marked ? checks.checkOn : checks.checkOff} `}</span>
                  <span className="flex-1 min-w-0 truncate">{session.title ?? ui.untitled}</span>
                  <span className="shrink-0 text-subtle">{`${current ? `${theme.icons.provider} ` : ""}${marks.join(sep)}`}</span>
                </div>
              );
            })}
          </>
        )}
      </div>
      {saved === undefined && (
        <div className="flex flex-row shrink-0 gap-x-1 whitespace-pre">
          <ZenCap {...raised} testId="library-new" label={ui.capNew} onPress={onNew} />
          <ZenCap
            {...raised}
            testId="library-admissions"
            label={ui.capAdmissions}
            onPress={pick(() => void library.openAdmissions())}
          />
          <ZenCap
            {...raised}
            testId="library-find"
            label={ui.capFind}
            onPress={pick(() => library.startSearch())}
          />
          <ZenCap
            testId="library-delete"
            fill="bg-danger-soft"
            ink="text-danger"
            edge="text-danger-soft"
            ascii={ascii}
            label={ui.capDelete}
            onPress={pick(() => void library.requestDelete())}
          />
        </div>
      )}
      <div className="border-t border-hair shrink-0" />
      <div className="flex flex-col shrink-0">
        <span className={`truncate whitespace-pre ${theme.typography.footnote}`}>
          {footer.replaceAll("  ", sep)}
        </span>
      </div>
      {deleting !== undefined && <DeleteConfirm {...{ library, state, ui, refocus }} />}
    </div>
  );
}
