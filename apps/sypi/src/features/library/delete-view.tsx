import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import type { LibraryConfig } from "../../config/domains/library.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import { fill } from "../../text/template.ts";
import { Button, IconButton } from "../../ui/button.tsx";
import { HintLine } from "../hint-line.tsx";
import type { Library, LibraryState } from "./types.ts";

interface Parts {
  readonly library: Library;
  readonly state: LibraryState;
  readonly ui: LibraryConfig;
  /** Gives the keys back to the list after a button was pressed. */
  readonly refocus: () => void;
}

/** Pin or unpin (labelled for what it will do to the selected or marked sessions), mark all or clear the marks, delete, and delete all. */
export function SelectionButtons({
  library,
  state,
  ui,
  list,
  refocus,
}: Parts & { readonly list: readonly LibrarySession[] }): ReactElement {
  const chosen =
    state.marked.size > 0
      ? list.filter((session) => state.marked.has(session.id))
      : list.filter((session) => session.id === state.selected);
  const allMarked = list.length > 0 && list.every((session) => state.marked.has(session.id));
  const allPinned = chosen.length > 0 && chosen.every((session) => session.pinned);
  // The hint line cuts its delete-all entry before the window is very wide, so the button names its
  // key; a phone has no keys to name.
  const { config } = useEnvironment();
  const phone = useRenderContext().viewport.columns < config.responsive.narrowColumns;
  return (
    <>
      <IconButton
        testId="library-pin"
        icon="pin"
        variant="quiet"
        tabStop={false}
        label={allPinned ? ui.unpinLabel : ui.pinLabel}
        onPress={() => {
          void library.togglePin();
          refocus();
        }}
      />
      <Button
        testId="library-mark-all"
        variant="quiet"
        tabStop={false}
        label={allMarked ? ui.clearMarksLabel : ui.markAllLabel}
        onPress={() => {
          library.markAll();
          refocus();
        }}
      />
      {ui.allowDelete && (
        <IconButton
          testId="library-delete"
          icon="trash"
          variant="quiet"
          tabStop={false}
          label={ui.deleteLabel}
          onPress={() => {
            void library.requestDelete();
            refocus();
          }}
        />
      )}
      {ui.allowDelete && (
        <Button
          testId="library-delete-all"
          variant="quiet"
          tabStop={false}
          label={phone ? ui.deleteAllLabel : fill(ui.deleteAllKeyed, { key: ui.keyDeleteAll })}
          onPress={() => {
            library.requestDeleteAll();
            refocus();
          }}
        />
      )}
    </>
  );
}

/** The question about a pending deletion, with its two answers. */
export function DeleteConfirm({ library, state, ui, refocus }: Parts): ReactElement {
  const ids = state.deleting?.ids ?? [];
  const question = state.deleting?.all
    ? fill(ui.deleteEvery, { count: ids.length })
    : ids.length === 1
      ? fill(ui.deleteOne, {
          title: state.sessions.find((session) => session.id === ids[0])?.title ?? ui.untitled,
        })
      : fill(ui.deleteMany, { count: ids.length });
  return (
    <div className="flex flex-col gap-1">
      <span className="text-danger break-words">{question}</span>
      <div className="flex flex-row items-center gap-2">
        <Button
          testId="library-delete-confirm"
          label={ui.deleteConfirmLabel}
          variant="destructive"
          tabStop={false}
          onPress={() => {
            void library.confirmDelete();
            refocus();
          }}
        />
        <Button
          testId="library-delete-keep"
          label={ui.deleteKeepLabel}
          variant="secondary"
          tabStop={false}
          onPress={() => {
            library.cancelDelete();
            refocus();
          }}
        />
        <HintLine hints={ui.hintsDelete} align="text-left" onNarrow />
      </div>
    </div>
  );
}
