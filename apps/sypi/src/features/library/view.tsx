import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { LibrarySession } from "../../runtime/control.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { fill } from "../session-commands/model.ts";
import type { Library } from "./state.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** Rows around the list: title and search, summary, notice, hints. */
const CHROME_ROWS = 4;

function Row({
  library,
  session,
  selected,
}: {
  readonly library: Library;
  readonly session: LibrarySession;
  readonly selected: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const marks = [session.pinned ? ui.pinned : "", session.archived ? ui.archived : ""].filter(
    (mark) => mark !== "",
  );
  return (
    <div
      className={`flex flex-row gap-2 px-2 ${selected ? "bg-raised" : ""}`}
      onClick={() => library.select(session.id)}
    >
      <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
      <span
        className={`flex-1 ${selected ? `${theme.typography.strong} text-accent` : "text-ink"}`}
      >
        {session.title ?? ui.untitled}
      </span>
      {marks.map((mark) => (
        <span key={mark} className="text-warning">
          {mark}
        </span>
      ))}
      <span className="text-subtle">{session.id}</span>
    </div>
  );
}

/** The full-screen session library: search, pin, archive, rename, sort and open. */
export function LibraryView({ library }: { readonly library: Library }): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const { rows } = useRenderContext().viewport;
  const state = useStore(library.state, (s) => s);
  const list = library.visible(state);
  const renaming = state.renaming !== undefined;
  const field = useRef<DirectHandle>(null);
  // The page took the composer's place: the field takes its focus, again after each mode switch.
  useEffect(() => field.current?.focus(), [renaming]);

  const onKeyDown = (event: KeyEvent): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const plain = event.modifiers.length === 0;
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
  const fit = Math.max(1, rows - CHROME_ROWS);
  const at = Math.max(
    0,
    list.findIndex((session) => session.id === state.selected),
  );
  const first = Math.min(Math.max(0, at - fit + 1), Math.max(0, list.length - fit));
  const shown = list.slice(first, first + fit);
  const viewName = { active: ui.active, archived: ui.archivedView, all: ui.all }[state.view];
  const summary = fill(ui.summary, {
    shown: list.length,
    total: state.sessions.length,
    view: viewName,
    order: state.order === "recent" ? ui.recent : ui.byTitle,
  });
  const empty =
    state.status === "loading"
      ? ui.loading
      : state.status === "unavailable"
        ? ui.unavailable
        : ui.noMatches;

  return (
    <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
      <div className="flex flex-row gap-2 px-2 bg-surface">
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {ui.title}
        </span>
        <span className="text-accent">{renaming ? ui.renaming : theme.icons.prompt}</span>
        <div className="flex-1" style={{ height: "1rem" }}>
          <TextArea
            key={renaming ? "rename" : "search"}
            ref={field}
            className="h-full w-full text-ink"
            placeholder={renaming ? "" : ui.placeholder}
            value={renaming ? (state.renaming ?? "") : state.query}
            onChange={(value) =>
              renaming ? library.setRenameText(value) : library.setQuery(value)
            }
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
      <span className="px-2 text-subtle">{summary}</span>
      <div className="flex flex-col flex-1 min-h-0">
        {shown.length === 0 && <span className="px-2 text-subtle">{empty}</span>}
        {shown.map((session) => (
          <Row
            key={session.id}
            library={library}
            session={session}
            selected={session.id === state.selected}
          />
        ))}
      </div>
      <span
        className={`px-2 bg-surface ${state.notice === undefined ? "text-subtle" : "text-danger"}`}
      >
        {state.notice ?? ui.hints}
      </span>
    </div>
  );
}
