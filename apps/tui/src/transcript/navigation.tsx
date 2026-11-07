/** @jsxImportSource @sytui/react */
import { createReactView } from "../presentation/react-bridge.tsx";
import { Button, Stack, Text, Transcript } from "@sytui/react";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { SEGMENT_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { createTranscriptState, transcriptCopyCommandId } from "./state.ts";
import { transcriptRecords } from "./record-view.ts";

/** Borderless one-row segments inside a raised track; Live reads as the selected segment while following. */
const SEGMENT = "border-0 rounded-md fg-muted hover:fg-heading";
const SEGMENT_ON = "border-0 rounded-md bg-selection fg-heading bold";

export function createTranscriptNavigation(initial: RuntimeClientSnapshot) {
  const model = createTranscriptState(initial, () => source.invalidate());
  function renderView(columns: number, rows: number) {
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
    } = model.read(columns - 2, rows);
    if (columns < 26 || rows < 4) return <Text text="Resize to read transcript" />;
    return (
      <Stack
        direction="column"
        gap={0}
        className="col w-full overflow-clip"
        style={{ layout: { padding: 1 } }}
      >
        {/* The track sits in a row so it hugs its segments instead of stretching across the column. */}
        <Stack direction="row" gap={0} className="row w-full">
          <Stack
            direction="row"
            gap={0}
            className="row items-center rounded-md bg-raised"
            style={{ layout: { width: { kind: "auto" } } }}
          >
            <Button
              label="Earlier entries"
              commandId={`transcript.earlier.${generation}`}
              disabled={offset === 0 && !canLoadOlder}
              variant="ghost"
              className={SEGMENT}
              {...SEGMENT_ROW_BUTTON}
            >
              Earlier
            </Button>
            <Button
              label="Later entries"
              commandId={`transcript.later.${generation}`}
              disabled={last >= total && !hasNewerHistory}
              variant="ghost"
              className={SEGMENT}
              {...SEGMENT_ROW_BUTTON}
            >
              Later
            </Button>
            <Button
              label="Follow live tail"
              commandId={`transcript.live.${generation}`}
              disabled={following}
              variant="ghost"
              className={following ? SEGMENT_ON : SEGMENT}
              {...SEGMENT_ROW_BUTTON}
            >
              Live
            </Button>
            <Button
              label="Load older history"
              commandId={`transcript.older.${generation}`}
              disabled={!canLoadOlder}
              variant="ghost"
              className={SEGMENT}
              {...SEGMENT_ROW_BUTTON}
            >
              Older
            </Button>
          </Stack>
        </Stack>
        <Stack direction="column" gap={0} className="col w-full overflow-clip pb-1">
          <Text className="truncate min-w-0" tone="muted" text={message} />
          {notice === "" ? null : <Text className="truncate min-w-0" tone="muted" text={notice} />}
        </Stack>
        <Transcript
          columns={columns - 2}
          {...transcriptRecords(entries, {
            columns: columns - 2,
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
  const source = createReactView({
    initialState: null,
    render: (_state, context) => renderView(context.viewport.columns, context.viewport.rows),
  });
  return {
    source,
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
      source.dispose();
    },
  };
}
