/** @jsxImportSource @sytui/react */
import { Button, Stack, Text, Transcript, useSyncExternalStore } from "@sytui/react";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { createPresentationStore } from "../presentation/react-store.ts";
import { createTranscriptState, transcriptCopyCommandId } from "./state.ts";
import { transcriptRecords } from "./record-view.ts";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";

export function createMinimalTranscriptNavigation(initial: RuntimeClientSnapshot) {
  const store = createPresentationStore();
  const model = createTranscriptState(initial, store.invalidate);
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
      canLoadOlder,
      hasNewerHistory,
    } = model.read(columns, rows);
    if (columns < 26 || rows < 4) return <Text text="Resize to read transcript" />;
    return (
      <Stack direction="column" gap={0} className="col w-full overflow-clip">
        <Stack direction="row" gap={1} className="row">
          <Button
            label="Earlier entries"
            commandId={`transcript.earlier.${generation}`}
            disabled={offset === 0 && !canLoadOlder}
            {...ONE_ROW_BUTTON}
          >
            Earlier
          </Button>
          <Button
            label="Later entries"
            commandId={`transcript.later.${generation}`}
            disabled={last >= total && !hasNewerHistory}
            {...ONE_ROW_BUTTON}
          >
            Later
          </Button>
          <Button
            label="Follow live tail"
            commandId={`transcript.live.${generation}`}
            disabled={following}
            {...ONE_ROW_BUTTON}
          >
            Live
          </Button>
          <Button
            label="Load older history"
            commandId={`transcript.older.${generation}`}
            disabled={!canLoadOlder}
            {...ONE_ROW_BUTTON}
          >
            Older
          </Button>
        </Stack>
        <Text tone="muted" text={message} />
        <Transcript
          columns={columns}
          {...transcriptRecords(entries, {
            columns,
            copyEnabled,
            copyCommandId: (rowId, index) => transcriptCopyCommandId(generation, rowId, index),
          })}
          maxMaterialized={windowSize}
          label="Captured transcript"
          emptyLabel="No captured messages"
        />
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
