/** @jsxImportSource @sytui/react */
import { createReactView } from "../presentation/react-bridge.tsx";
import { Button, Stack, Text, Transcript } from "@sytui/react";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { createTranscriptState } from "./state.ts";
import { transcriptRecords } from "./record-view.ts";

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
      results,
      message,
      canLoadOlder,
      hasNewerHistory,
    } = model.read(columns, rows);
    if (columns < 26 || rows < 4) return <Text text="Resize to read transcript" />;
    const buttonStyle = ONE_ROW_BUTTON.style;
    return (
      <Stack direction="column" gap={0} className="col overflow-clip">
        <Stack direction="row" gap={1} className="row">
          <Button
            label="Earlier entries"
            commandId={`transcript.earlier.${generation}`}
            disabled={offset === 0 && !canLoadOlder}
            variant="ghost"
            {...ONE_ROW_BUTTON}
          >
            Earlier
          </Button>
          <Button
            label="Later entries"
            commandId={`transcript.later.${generation}`}
            disabled={last >= total && !hasNewerHistory}
            variant="ghost"
            {...ONE_ROW_BUTTON}
          >
            Later
          </Button>
          <Button
            label="Follow live tail"
            commandId={`transcript.live.${generation}`}
            disabled={following}
            variant="ghost"
            {...ONE_ROW_BUTTON}
          >
            Live
          </Button>
          <Button
            label="Load older history"
            commandId={`transcript.older.${generation}`}
            disabled={!canLoadOlder}
            variant="ghost"
            {...ONE_ROW_BUTTON}
          >
            Older
          </Button>
        </Stack>
        <Text tone="muted" text={message} />
        <Transcript
          columns={columns}
          {...transcriptRecords(entries)}
          maxMaterialized={windowSize}
          label="Captured transcript"
          emptyLabel="No captured messages"
        />
        {results.map((entry) => (
          <Button
            key={entry.id}
            label={`Expand result ${entry.title ?? entry.id}`}
            commandId={`transcript.result.${generation}.${entry.id}`}
            style={buttonStyle}
          />
        ))}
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
    setHistoryLoader: model.setHistoryLoader,
    updateSnapshot: model.updateSnapshot,
    dispose(): void {
      model.dispose();
      source.dispose();
    },
  };
}
