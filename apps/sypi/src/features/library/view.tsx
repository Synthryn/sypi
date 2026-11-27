import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { LibrarySession } from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { hintRows, KeyHints } from "../key-hints.tsx";
import { SHELL_ROWS, wrapRows } from "../page-shell.tsx";
import { fill } from "../session-commands/model.ts";
import { windowOf } from "./order.ts";
import { Button, Card, Chip } from "../ui.tsx";
import { SavedList, previewRows } from "./saved-view.tsx";
import type { Library } from "./state.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** Rows around the list besides the footer line(s): title and search, summary. */
const CHROME_ROWS = 2;

function Row({
  library,
  session,
  selected,
  marked,
  link,
}: {
  readonly library: Library;
  readonly session: LibrarySession;
  readonly selected: boolean;
  /** Set while sessions are marked: whether this one is. */
  readonly marked: boolean | undefined;
  /** Where the session was forked from, when forks are nested. */
  readonly link: SessionForkLink | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const marks = [session.pinned ? ui.pinned : "", session.archived ? ui.archived : ""].filter(
    (mark) => mark !== "",
  );
  const depth = link === undefined ? 0 : library.depthOf(session.id);
  const indent = config.fork.treeIndent.repeat(Math.max(0, depth - 1));
  return (
    <div
      className={`flex flex-col ${selected ? "bg-selected" : ""} ${theme.radius.control}`}
      onClick={() => library.select(session.id)}
    >
      <div className="flex flex-row items-center gap-2 px-2">
        <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
        {marked !== undefined && (
          <span className={marked ? "text-accent" : "text-subtle"}>
            {marked ? ui.marked : ui.unmarked}
          </span>
        )}
        <span
          className={`flex-1 ${selected ? `${theme.typography.strong} text-accent` : "text-ink"}`}
        >
          {indent}
          {depth > 0 ? config.fork.treeBranch : ""}
          {session.title ?? ui.untitled}
        </span>
        {marks.map((mark) => (
          <Chip key={mark} tone="warning">
            {mark}
          </Chip>
        ))}
        <span className={`text-subtle ${theme.typography.chrome}`}>{session.id}</span>
      </div>
      {link !== undefined && (
        <span className="px-2 text-subtle">
          {config.fork.treeIndent}
          {indent}
          {depth > 0 ? config.fork.treeIndent : ""}
          {fill(config.fork.forkedFrom, { excerpt: link.excerpt })}
        </span>
      )}
    </div>
  );
}

/** The full-screen session library: search, pin, archive, rename, sort and open. */
export function LibraryView({ library }: { readonly library: Library }): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const { rows: screenRows, columns } = useRenderContext().viewport;
  const state = useStore(library.state, (s) => s);
  const list = library.visible(state);
  const renaming = state.renaming !== undefined;
  const saved = state.saved;
  const notice = state.notice ?? saved?.notice;
  const footer =
    notice ??
    (saved !== undefined
      ? ui.hintsRecorded
      : state.marked.size > 0
        ? fill(ui.hintsMarked, { count: state.marked.size })
        : ui.hints);
  // What is left of the screen for the list: the shell keeps its header and status line.
  const footerRows =
    notice === undefined
      ? hintRows(footer, columns - 2, config.layout.hintsOneRow)
      : wrapRows(footer, columns - 2).length;
  const rows = screenRows - SHELL_ROWS - footerRows;
  const field = useRef<DirectHandle>(null);
  // The page took the composer's place: the field takes its focus, again after each mode switch.
  useEffect(() => field.current?.focus(), [renaming]);

  const onKeyDown = (event: KeyEvent): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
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
      [ui.keyRename, () => library.startRename()],
      [ui.keySort, () => library.toggleOrder()],
      [ui.keyMark, () => library.toggleMark()],
      [ui.keyMarkAll, () => library.markAll()],
      [ui.keyAdmissions, () => void library.openAdmissions()],
      [ui.keySearch, () => library.startSearch()],
    ];
    const chord = chords.find(([keys]) => keys !== "" && matchesChord(event, keys));
    if (chord !== undefined) {
      consume();
      chord[1]();
    } else if (plain && event.key === "Escape") {
      consume();
      library.close();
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
      library.move((event.key === "PageDown" ? 1 : -1) * Math.max(1, rows - CHROME_ROWS));
    }
  };

  // Only the rows that fit are drawn, so a long library costs no more than a short one.
  const fit = Math.max(1, rows - CHROME_ROWS - (saved === undefined ? 0 : previewRows(saved)));
  const at = Math.max(
    0,
    list.findIndex((session) => session.id === state.selected),
  );
  const nested = config.fork.nest;
  const [first, end] = windowOf(
    list.map((session) => (nested && state.forks.has(session.id) ? 2 : 1)),
    at,
    fit,
  );
  const shown = list.slice(first, end);
  const viewName = { active: ui.active, archived: ui.archivedView, all: ui.all }[state.view];
  const summary = fill(ui.summary, {
    shown: list.length,
    total: state.sessions.length,
    view: viewName,
    order: state.order === "recent" ? ui.recent : ui.byTitle,
  });
  const empty = state.filtering
    ? ui.filtering
    : state.status === "loading"
      ? ui.loading
      : state.status === "unavailable"
        ? ui.unavailable
        : ui.noMatches;

  return (
    <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
      <div className="flex flex-row items-center gap-2 px-2 bg-surface">
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {ui.title}
        </span>
        {saved !== undefined && (
          <span className={`${theme.typography.strong} text-ink`}>{library.savedHeading()}</span>
        )}
        {renaming && <span className="text-accent">{ui.renaming}</span>}
        <div className={`flex-1 px-2 bg-raised ${theme.radius.control}`} style={{ height: "1rem" }}>
          <TextArea
            key={renaming ? "rename" : saved === undefined ? "search" : saved.kind}
            ref={field}
            className="h-full w-full text-ink"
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
        <Button onClick={() => library.close()}>{ui.close}</Button>
      </div>
      {saved === undefined && <span className="px-2 text-subtle">{summary}</span>}
      {saved === undefined ? (
        <div className="flex flex-col flex-1 min-h-0">
          {shown.length === 0 && (
            <div className="px-2">
              <Card>
                <span className="text-subtle">{empty}</span>
              </Card>
            </div>
          )}
          {shown.map((session) => (
            <Row
              key={session.id}
              library={library}
              session={session}
              selected={session.id === state.selected}
              marked={state.marked.size === 0 ? undefined : state.marked.has(session.id)}
              link={nested ? state.forks.get(session.id) : undefined}
            />
          ))}
        </div>
      ) : (
        <SavedList view={saved} fit={fit} />
      )}
      <div className="px-2 bg-surface">
        {notice === undefined ? (
          <KeyHints hints={footer} />
        ) : (
          <span className="text-danger">{footer}</span>
        )}
      </div>
    </div>
  );
}
