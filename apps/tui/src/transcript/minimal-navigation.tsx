/** @jsxImportSource @sytui/react */
import { Button, Stack, Text, Transcript, useSyncExternalStore } from "@sytui/react";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { createPresentationStore } from "../presentation/react-store.ts";
import { createTranscriptState, transcriptCopyCommandId } from "./state.ts";
import { transcriptRecords } from "./record-view.ts";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";

const quiet = (text: string) => ({
  variant: "ghost" as const,
  className: "border-0 rounded-none fg-muted",
  style: {
    layout: {
      ...ONE_ROW_BUTTON.style.layout,
      width: { kind: "cells" as const, value: text.length },
    },
  },
});

export function createMinimalTranscriptNavigation(initial: RuntimeClientSnapshot) {
  const store = createPresentationStore();
  const model = createTranscriptState(initial, store.invalidate, "minimal");
  function Navigation({ columns, rows }: { readonly columns: number; readonly rows: number }) {
    useSyncExternalStore(store.subscribe, store.getSnapshot);
    const {
      generation,
      offset,
      total,
      last,
      following,
      windowSize,
      entries,
      copyEnabled,
      message,
      notice,
      canLoadOlder,
      hasNewerHistory,
    } = model.read(columns, rows);
    if (columns < 26 || rows < 4) return <Text text="Resize to read transcript" />;
    const atStart = offset === 0 && !canLoadOlder;
    // The buttons take 33 cells; below this width they would truncate the reader position.
    const narrow = columns < 60;
    const atEnd = last >= total && !hasNewerHistory;
    return (
      <Stack direction="column" gap={0} className="col w-full grow overflow-clip">
        <Transcript
          columns={columns}
          {...transcriptRecords(entries, {
            columns,
            copyEnabled,
            look: "minimal",
            copyCommandId: (rowId, index) => transcriptCopyCommandId(generation, rowId, index),
          })}
          maxMaterialized={windowSize}
          label="Captured transcript"
          emptyLabel="No captured messages"
        />
        <Text className="grow" text=" " />
        {notice === "" ? null : <Text className="truncate min-w-0" tone="muted" text={notice} />}
        {narrow ? <Text className="truncate min-w-0" tone="muted" text={message} /> : null}
        <Stack direction="row" gap={2} className="row fg-muted">
          {narrow ? null : <Text className="grow truncate min-w-0" tone="muted" text={message} />}
          {atStart && atEnd && following ? null : (
            <>
              <Button
                label="Earlier entries"
                commandId={`transcript.earlier.${generation}`}
                disabled={atStart}
                {...quiet("↑ earlier")}
              >
                ↑ earlier
              </Button>
              <Button
                label="Later entries"
                commandId={`transcript.later.${generation}`}
                disabled={atEnd}
                {...quiet("↓ later")}
              >
                ↓ later
              </Button>
              <Button
                label="Follow live tail"
                commandId={`transcript.live.${generation}`}
                disabled={following}
                {...quiet("live")}
              >
                live
              </Button>
              <Button
                label="Load older history"
                commandId={`transcript.older.${generation}`}
                disabled={!canLoadOlder}
                {...quiet("older")}
              >
                older
              </Button>
            </>
          )}
        </Stack>
      </Stack>
    );
  }
  return {
    Component: Navigation,
    subscribe: store.subscribe,
    get actions() {
      return model.actions;
    },
    revealCapturedEntry: model.revealCapturedEntry,
    setOriginalOpener: model.setOriginalOpener,
    setCopy: model.setCopy,
    setHistoryLoader: model.setHistoryLoader,
    updateSnapshot: model.updateSnapshot,
    dispose(): void {
      model.dispose();
      store.dispose();
    },
  };
}
