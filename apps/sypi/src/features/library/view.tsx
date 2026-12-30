import { Fragment, useCallback, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "@synthryn/sytui";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useShortcut } from "../../ui/shortcut.ts";
import { ControlHeight } from "../../ui/control-size.ts";
import { useSearchControlHeight } from "../../ui/search-rows.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Kbd,
  Loading,
  Notice,
  Skeleton,
  fieldEdit,
  gap,
  px,
  useBarRule,
  useMetrics,
} from "../../ui/index.ts";
import { useBarHeight } from "../../ui/metrics.ts";
import { matchesChord } from "../composer/model.ts";
import { HintLine } from "../hint-line.tsx";
import { SearchField } from "../../ui/list.tsx";
import { DeleteConfirm } from "./delete-view.tsx";
import { keyHints } from "./hint-keys.ts";
import { drawn } from "./order.ts";
import { SessionPreviewPane } from "./preview-view.tsx";
import { GroupHeader, LibraryRow } from "./row-view.tsx";
import { SavedList, previewRows } from "./saved-view.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { LibraryToolbar } from "./toolbar-view.tsx";
import type { Library } from "./types.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

export function LibraryView({
  library,
  onPack,
  onImport,
  onNew,
  client,
}: {
  readonly library: Library;
  readonly onPack: () => Promise<void>;
  readonly onImport: (path: string) => Promise<void>;
  readonly onNew: () => void;
  readonly client: ClientStore;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  const newKey = useShortcut("session.new");
  const { rows: screenRows, columns } = useRenderContext().viewport;
  const metrics = useMetrics();
  const state = useStore(library.state, (s) => s);
  const activeId = useStore(client, (s) => s.activeSessionId);
  const list = library.visible(state);
  const renaming = state.renaming !== undefined;
  const importing = state.importing !== undefined;
  const saved = state.saved;
  const notice = state.notice ?? saved?.notice;
  const deleting = state.deleting;
  const footer =
    notice ??
    keyHints(
      saved !== undefined
        ? ui.hintsRecorded
        : state.marked.size > 0
          ? fill(ui.hintsMarked, { count: state.marked.size })
          : ui.hints,
      ui,
    );
  // Rows left for the list after the header and status lines, title row, search field, toolbar,
  // summary and footer.
  const minimal = useUiMode() === "minimal";
  const rowHeight = 3;
  const toolbarRows = saved === undefined ? metrics.buttonRows : 0;
  const rows = screenRows - metrics.headerRows - 1 - metrics.buttonRows * 2 - toolbarRows - 2 - 1;
  const scroller = useRef<DirectHandle>(null);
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
  useEffect(() => field.current?.focus(), [renaming, importing]);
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
    if (importing || renaming) {
      if (plain && (event.key === "Escape" || event.key === "Enter")) {
        consume();
        const enter = event.key === "Enter";
        if (importing) void (enter ? onImport(state.importing ?? "") : library.cancelImport());
        else void (enter ? library.commitRename() : library.cancelRename());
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
      library.move(
        (event.key === "PageDown" ? 1 : -1) *
          Math.max(1, Math.floor((scroller.current?.getRect()?.height ?? rows) / rowHeight)),
      );
    }
  };

  const fit = Math.max(1, rows - (saved === undefined ? 0 : previewRows(saved)));
  const nested = config.fork.nest;
  const at = Math.max(
    0,
    list.findIndex((session) => session.id === state.selected),
  );
  const [first, end] = drawn(at, list.length);
  const shown = list.slice(first, end);
  const viewName = {
    active: ui.active,
    archived: ui.archivedView,
    all: ui.all,
  }[state.view];
  // Every session in scope, archived ones included.
  const total = state.sessions.filter((session) => library.inScope(session, state)).length;
  const summary = {
    shown: list.length,
    total,
    view: viewName,
    order: state.order === "recent" ? ui.recent : ui.byTitle,
    scope: state.scope === "profile" ? ui.scopeProfile : ui.scopeAll,
  };
  const isLoading = state.filtering || state.status === "loading";
  const isUnavailable = !state.filtering && state.status === "unavailable";
  const fresh = !isLoading && !isUnavailable && state.query.trim() === "" && total === 0;
  const pad = px(metrics.page);
  const barHeight = useBarHeight();
  const searchControls = useSearchControlHeight();
  const { frame, rule } = useBarRule();
  // A pixel rule overlays the header's last row: the page header is then its own padded row, otherwise the rule row is the border.
  const headPad =
    rule !== null ? "pt-row-1 pb-row-1 mb-row-1" : frame === "" ? "pb-row-2" : "pb-row-1";
  // The column has a fixed width that the content fills, padded only where the window is no wider.
  const width = minimal ? ui.minimalWidth : ui.width;
  const inner = columns > width && !(previewShown && !stacked) ? "" : pad;

  return (
    <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
      <div className={`flex flex-col shrink-0 ${frame} ${headPad}`}>
        <div className="flex flex-row items-center gap-2 pl-col-2 pr-col-1">
          <span className={`${theme.typography.body} ${theme.typography.strong} text-ink`}>
            {ui.title}
          </span>
          {saved !== undefined && (
            <span className={`${theme.typography.headline} text-ink`}>
              {library.savedHeading()}
            </span>
          )}
          {renaming && <span className="text-primary">{ui.renaming}</span>}
          {importing && <span className="text-primary">{ui.importPrompt}</span>}
          <div className="flex-1" />
          <ControlHeight.Provider value={barHeight}>
            <Button
              testId="library-close"
              tabStop={false}
              label={ui.close}
              trailing={<Kbd keys="Esc" literal />}
              onPress={() => library.close()}
            />
          </ControlHeight.Provider>
        </div>
        {rule}
      </div>
      <div
        className="flex flex-col flex-1 min-h-0 self-center"
        style={{
          width: `${previewShown && !stacked ? columns : Math.min(width, columns)}ch`,
        }}
      >
        <div className={`flex flex-row items-center ${gap(2)} ${inner}`}>
          <div className="flex-1 min-w-0">
            <SearchField
              testId="library-search"
              fieldRef={field}
              fieldKey={
                importing
                  ? "import"
                  : renaming
                    ? "rename"
                    : saved === undefined
                      ? "search"
                      : saved.kind
              }
              icon={renaming || importing ? "prompt" : "search"}
              label={ui.placeholder}
              placeholder={
                importing
                  ? ui.importPlaceholder
                  : renaming || saved?.kind === "admissions"
                    ? ""
                    : saved?.kind === "messages"
                      ? ui.searchPlaceholder
                      : ui.placeholder
              }
              value={
                importing
                  ? (state.importing ?? "")
                  : renaming
                    ? (state.renaming ?? "")
                    : saved === undefined
                      ? state.query
                      : saved.query
              }
              onChange={(value) =>
                importing
                  ? library.setImportText(value)
                  : renaming
                    ? library.setRenameText(value)
                    : saved?.kind === "admissions"
                      ? undefined
                      : library.setQuery(value)
              }
              onKeyDown={onKeyDown}
            />
          </div>
          <ControlHeight.Provider value={searchControls}>
            {saved === undefined && (
              <Button
                testId="library-import"
                icon="plus"
                iconOnly={false}
                tabStop={false}
                label={ui.importLabel}
                onPress={() => {
                  library.startImport();
                  refocus();
                }}
              />
            )}
            {saved === undefined && (
              <Button
                testId="library-new"
                variant="primary"
                icon="plus"
                tabStop={false}
                label={ui.newLabel}
                onPress={onNew}
              />
            )}
          </ControlHeight.Provider>
        </div>
        {saved === undefined && (
          <LibraryToolbar
            {...{ library, state, ui, refocus, pad: inner, list, previewShown }}
            summary={fill(ui.summary, summary)}
          />
        )}
        {saved === undefined ? (
          <div className={`flex ${stacked ? "flex-col" : "flex-row"} flex-1 min-h-0 ${inner}`}>
            <div ref={scroller} className="flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto">
              {shown.length === 0 && isLoading && (
                <div className="flex flex-col px-2">
                  <Loading label={state.filtering ? ui.filtering : ui.loading} />
                  <Skeleton rows={3} />
                </div>
              )}
              {shown.length === 0 && isUnavailable && (
                <ErrorState title={ui.unavailable} onRetry={() => void library.open()} />
              )}
              {shown.length === 0 && !isLoading && !isUnavailable && fresh && (
                <EmptyState
                  icon="session"
                  iconTone="accent"
                  title={ui.noSessionsTitle}
                  hint={fill(ui.noSessions, {
                    newSession: newKey === undefined ? "/new" : `${newKey} or /new`,
                  })}
                />
              )}
              {shown.length === 0 && !isLoading && !isUnavailable && !fresh && (
                <EmptyState icon="search" title={ui.noMatches} />
              )}
              <Card flush bordered fill="bg-canvas" className="flex flex-col w-full shrink-0">
                {shown.map((session, offset) => (
                  <Fragment key={session.id}>
                    <GroupHeader text={library.headerOf(session.id)} />
                    <LibraryRow
                      position={first + offset}
                      library={library}
                      session={session}
                      selected={session.id === state.selected}
                      marked={state.marked.size === 0 ? undefined : state.marked.has(session.id)}
                      link={nested ? state.forks.get(session.id) : undefined}
                      depth={
                        nested && state.forks.has(session.id) ? library.depthOf(session.id) : 0
                      }
                      refocus={refocus}
                      roomy
                      hairline={minimal}
                      current={session.id === activeId}
                    />
                  </Fragment>
                ))}
              </Card>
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
      </div>
      <div className={`flex flex-col ${pad}`}>
        {notice === undefined ? (
          <HintLine hints={footer} align="text-left" onNarrow />
        ) : (
          <Notice tone={notice === state.succeeded ? "success" : "danger"}>{footer}</Notice>
        )}
      </div>
      {deleting !== undefined && <DeleteConfirm {...{ library, state, ui, refocus }} />}
    </div>
  );
}
