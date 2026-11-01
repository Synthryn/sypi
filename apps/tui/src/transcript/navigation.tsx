/** @jsxImportSource @sytui/react */
import { renderReactLayout } from "../presentation/react-compat.ts";
import { createAppSource } from "sytui";
import { Button, Stack, Text, Transcript } from "@sytui/react";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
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
    const buttonStyle = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
    return (
      <Stack direction="column" gap={0} className="col overflow-clip">
        <Stack direction="row" gap={1} className="row">
          <Button
            label="Earlier entries"
            commandId={`transcript.earlier.${generation}`}
            disabled={offset === 0 && !canLoadOlder}
            style={buttonStyle}
          >
            Earlier
          </Button>
          <Button
            label="Later entries"
            commandId={`transcript.later.${generation}`}
            disabled={last >= total && !hasNewerHistory}
            style={buttonStyle}
          >
            Later
          </Button>
          <Button
            label="Follow live tail"
            commandId={`transcript.live.${generation}`}
            disabled={following}
            style={buttonStyle}
          >
            Live
          </Button>
          <Button
            label="Load older history"
            commandId={`transcript.older.${generation}`}
            disabled={!canLoadOlder}
            style={buttonStyle}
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
  const source = createAppSource({
    initialState: null,
    render: (_state, context) =>
      renderReactLayout(
        renderView(context?.viewport.columns ?? 80, context?.viewport.rows ?? 24),
        {},
      ),
  });
  return {
    source,
    view(columns: number, rows: number) {
      return source.render(source.getSnapshot(), { viewport: { columns, rows } });
    },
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
