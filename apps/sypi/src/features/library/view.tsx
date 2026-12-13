import { memo, useCallback, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import type { LibrarySession } from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { HintLine } from "../hint-line.tsx";
import { PageField } from "../page-field.tsx";
import { IconButton } from "../../ui/button.tsx";
import { DeleteConfirm, SelectionButtons } from "./delete-view.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { ListRow } from "../../ui/list.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { Icon } from "../../ui/icon.tsx";
import { SessionPreviewPane } from "./preview-view.tsx";
import { gapY, px } from "../../ui/space.ts";
import { linkLine } from "../fork/model.ts";
import { windowOf } from "./order.ts";
import { SavedList, previewRows } from "./saved-view.tsx";
import type { Library } from "./types.ts";
import { fill } from "../../text/template.ts";
import { fieldEdit } from "../../ui/field-keys.ts";
import { Summary } from "./summary.tsx";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** Cells of a session id the row shows: enough to tell sessions apart, short enough to leave the title room. */
const ID_CELLS = 8;

/** Memoized: a step of the selection redraws the two rows it touches, not the whole window. */
const Row = memo(function Row({
  position,
  library,
  session,
  selected,
  marked,
  link,
  depth,
  refocus,
  roomy,
}: {
  readonly library: Library;
  readonly session: LibrarySession;
  readonly selected: boolean;
  /** Set while sessions are marked: whether this one is. */
  readonly marked: boolean | undefined;
  /** The row's place in the list: the stable part of its test id (titles repeat, session ids differ per home). */
  readonly position: number;
  /** Where the session was forked from, when forks are nested. */
  readonly link: SessionForkLink | undefined;
  /** How many listed ancestors the session has. */
  readonly depth: number;
  /** Gives the page's key field the focus back after a tap. */
  readonly refocus: () => void;
  /** The row is tall enough to carry where a fork came from under its title. */
  readonly roomy: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const marks = [
    session.pinned ? ui.pinned : "",
    session.archived ? ui.archived : "",
    session.profileDeleted ? ui.profileDeletedMark : "",
  ].filter((mark) => mark !== "");
  const indent = config.fork.treeIndent.repeat(Math.max(0, depth - 1));
  const forked = link === undefined ? "" : linkLine(link, config);
  return (
    <ListRow
      testId={`library-row-${position}`}
      selected={selected}
      icon="session"
      title={`${marked === undefined ? "" : `${marked ? ui.marked : ui.unmarked} `}${indent}${depth > 0 ? config.fork.treeBranch : ""}${session.title ?? ui.untitled}`}
      {...(forked !== "" && roomy ? { subtitle: forked } : {})}
      accessory={
        <div className="flex flex-row items-center gap-1">
          {marks.map((mark) => (
            <Chip key={mark} tone="warning" text={mark} />
          ))}
          <span className={`truncate ${theme.typography.footnote}`}>
            {forked !== "" && !roomy ? forked : session.id.slice(0, ID_CELLS)}
          </span>
        </div>
      }
      onPress={() => {
        library.select(session.id);
        refocus();
      }}
    />
  );
});

/** The full-screen session library: search, pin, archive, rename, sort and open. */
export function LibraryView({
  library,
  onPack,
}: {
  readonly library: Library;
  readonly onPack: () => Promise<void>;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const { rows: screenRows, columns } = useRenderContext().viewport;
  const metrics = useMetrics();
  const state = useStore(library.state, (s) => s);
  const list = library.visible(state);
  const renaming = state.renaming !== undefined;
  const saved = state.saved;
  const notice = state.notice ?? saved?.notice;
  const deleting = state.deleting;
  const footer =
    notice ??
    (saved !== undefined
      ? ui.hintsRecorded
      : state.marked.size > 0
        ? fill(ui.hintsMarked, { count: state.marked.size })
        : ui.hints);
  // What is left of the screen for the list: the shell keeps its header and status line, the page
  // its title row, the search field, the summary and one footer line.
  const titleRows = metrics.buttonRows;
  const rowHeight = metrics.buttonRows;
  const rows =
    screenRows -
    metrics.headerRows -
    1 -
    titleRows -
    metrics.buttonRows -
    2 -
    1 -
    (deleting === undefined ? 0 : metrics.buttonRows + 1);
  // Beside the list on a wide screen, below it (half the rows) on a narrow one; the key toggles.
  const wide = columns >= ui.previewWidth;
  const previewShown =
    saved === undefined && list.length > 0 && (state.peek ?? (wide && ui.preview));
  const stacked = previewShown && !wide;
  const field = useRef<DirectHandle>(null);
  useEffect(() => {
    if (previewShown && state.selected !== undefined) void library.loadPreview(state.selected);
  }, [library, previewShown, state.selected, state.status]);
  // The page took the composer's place: the field takes its focus, again after each mode switch.
  useEffect(() => field.current?.focus(), [renaming]);
  const refocus = useCallback(() => field.current?.focus(), []);

  const onKeyDown = (event: KeyEvent): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (fieldEdit(event)) return event.stopPropagation(); // the field's line edit, in every mode
    const plain = event.modifiers.length === 0;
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
    if (deleting !== undefined) {
      if (plain && (event.key === "Escape" || event.key === "Enter")) {
        consume();
        if (event.key === "Enter") void library.confirmDelete();
        else library.cancelDelete();
      }
      return;
    }
    if (renaming) {
      if (plain && (event.key === "Escape" || event.key === "Enter")) {
        consume();
        if (event.key === "Enter") void library.commitRename();
        else library.cancelRename();
      }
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
      [ui.keyPreview, () => library.togglePreview(previewShown)],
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
      library.move((event.key === "PageDown" ? 1 : -1) * Math.max(1, Math.floor(rows / rowHeight)));
    }
  };

  // Only the rows that fit are drawn, so a long library costs no more than a short one.
  const fit = Math.max(
    1,
    stacked ? Math.floor(rows / 2) : rows - (saved === undefined ? 0 : previewRows(saved)),
  );
  const at = Math.max(
    0,
    list.findIndex((session) => session.id === state.selected),
  );
  const nested = config.fork.nest;
  const [first, end] = windowOf(
    list.map((session) =>
      nested && state.forks.has(session.id) && rowHeight > 1 ? rowHeight + 1 : rowHeight,
    ),
    at,
    fit,
  );
  const shown = list.slice(first, end);
  const viewName = { active: ui.active, archived: ui.archivedView, all: ui.all }[state.view];
  // What the view holds before the search narrows it: archived sessions are not in "active".
  const total = state.sessions.filter(
    (session) =>
      library.inScope(session, state) &&
      (state.view === "all" || session.archived === (state.view === "archived")),
  ).length;
  const summary = {
    shown: list.length,
    total,
    view: viewName,
    order: state.order === "recent" ? ui.recent : ui.byTitle,
    scope: state.scope === "profile" ? ui.scopeProfile : ui.scopeAll,
  };
  const fresh =
    !state.filtering &&
    state.status !== "loading" &&
    state.status !== "unavailable" &&
    state.query.trim() === "" &&
    total === 0;
  const empty = state.filtering
    ? ui.filtering
    : state.status === "loading"
      ? ui.loading
      : state.status === "unavailable"
        ? ui.unavailable
        : fresh
          ? ui.noSessions
          : ui.noMatches;

  const pad = px(metrics.page);
  return (
    <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
      <div className={`flex flex-row items-center gap-2 ${pad}`}>
        <span className={`${theme.typography.body} ${theme.typography.strong} text-ink`}>
          {ui.title}
        </span>
        {saved !== undefined && (
          <span className={`${theme.typography.headline} text-ink`}>{library.savedHeading()}</span>
        )}
        {renaming && <span className="text-accent">{ui.renaming}</span>}
        <div className="flex-1" />
        {saved === undefined && (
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
        )}
        {saved === undefined && <SelectionButtons {...{ library, state, ui, list, refocus }} />}
        <IconButton
          testId="library-close"
          icon="close"
          variant="quiet"
          tabStop={false}
          label={ui.close}
          onPress={() => library.close()}
        />
      </div>
      <div className={`flex flex-row ${pad}`}>
        <PageField
          testId="library-search"
          fieldRef={field}
          fieldKey={renaming ? "rename" : saved === undefined ? "search" : saved.kind}
          icon={renaming ? "prompt" : "search"}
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
        <Summary
          template={ui.summary}
          values={summary}
          className={`${pad} pt-row-1 ${theme.typography.footnote}`}
          onScope={() => (library.toggleScope(), refocus())}
        />
      )}
      {saved === undefined ? (
        <div className={`flex ${stacked ? "flex-col" : "flex-row"} flex-1 min-h-0 ${pad}`}>
          <div className="flex flex-col flex-1 min-w-0 min-h-0">
            {shown.length === 0 && (
              <div className={`flex flex-col items-center ${gapY(1)} py-row-1`}>
                <Icon name="session" className={`text-accent ${theme.typography.headline}`} />
                {fresh && (
                  <span className={`text-ink text-center ${theme.typography.strong}`}>
                    {ui.noSessionsTitle}
                  </span>
                )}
                <span className="text-subtle text-center break-words">{empty}</span>
              </div>
            )}
            {shown.map((session, offset) => (
              <Row
                position={first + offset}
                key={session.id}
                library={library}
                session={session}
                selected={session.id === state.selected}
                marked={state.marked.size === 0 ? undefined : state.marked.has(session.id)}
                link={nested ? state.forks.get(session.id) : undefined}
                depth={nested && state.forks.has(session.id) ? library.depthOf(session.id) : 0}
                refocus={refocus}
                roomy={rowHeight > 1}
              />
            ))}
          </div>
          {previewShown && (
            <SessionPreviewPane
              session={list.find((session) => session.id === state.selected)}
              preview={
                state.selected === undefined ? undefined : state.previews.get(state.selected)
              }
            />
          )}
        </div>
      ) : (
        <SavedList view={saved} fit={fit} />
      )}
      <div className={`flex flex-col ${pad}`}>
        {deleting !== undefined ? (
          <DeleteConfirm {...{ library, state, ui, refocus }} />
        ) : notice === undefined ? (
          <HintLine hints={footer} align="text-left" onNarrow />
        ) : (
          <span className="text-danger">{footer}</span>
        )}
      </div>
    </div>
  );
}
