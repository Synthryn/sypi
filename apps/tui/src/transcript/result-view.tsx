/** @jsxImportSource @sytui/react */
import { Button, Dialog, Diff, Stack, Text } from "@sytui/react";
import { createReactView } from "../presentation/react-bridge.tsx";
import { OwnedAction, boundCommand } from "../presentation/owned-actions.tsx";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { originalCaptureNote } from "../sessions/original-capture.ts";
import {
  adjacentHunk,
  diffHunks,
  diffLayout,
  diffPageWidth,
  newHunkSource,
} from "./diff-layout.ts";
import { diffPage } from "./diff-page.ts";

export type ResultCopy = (text: string) => Promise<string>;

/** Large results paginate at 80 logical lines, or sooner to fit the viewport. */
export const RESULT_PAGE_LINES = 80;
export function createResultView(
  peer: Pick<RemoteProfilePeer, "getSessionOriginal" | "getSessionOriginalRange">,
  getContext: () => string | undefined,
  composerId: string,
  copy?: ResultCopy,
) {
  let owner: string | undefined;
  let revision = 0;
  let open = false;
  let message = "";
  let captureNote = "";
  let lines: string[] = [];
  let diff = false;
  let offset = 0;
  let pageSize = RESULT_PAGE_LINES;
  let disposed = false;
  let preferSplit = true;
  let hunks: number[] = [];
  let patch = "";
  let left = 0;
  let contentColumns = 1;
  let copyNote = "";
  function navigateHunk(direction: -1 | 1) {
    reconcile();
    if (!open || !diff) return;
    offset = adjacentHunk(hunks, offset, direction);
    left = 0;
    source.invalidate();
  }
  async function copyContent(kind: "patch" | "source") {
    reconcile();
    if (!open || !diff || !copy) return;
    const text = kind === "patch" ? patch : newHunkSource(lines, hunks, offset);
    if (text === undefined) return;
    const captured = revision;
    try {
      const note = await copy(text);
      reconcile();
      if (open && revision === captured) copyNote = note;
    } catch {
      if (open && revision === captured) copyNote = "Clipboard unavailable; nothing copied.";
    }
    source.invalidate();
  }
  function reconcile() {
    if (open && owner !== getContext()) {
      open = false;
      revision++;
      lines = [];
    }
  }
  const own = (commandId: string) => boundCommand(commandId, revision);
  const source = createReactView({
    initialState: null,
    render: (_state, context) => {
      reconcile();
      if (!open) return <Stack />;
      const columns = context.viewport.columns;
      const layout = diffLayout(columns, context.viewport.rows, preferSplit);
      pageSize = layout.pageSize;
      contentColumns = layout.contentColumns;
      return (
        <>
          {Object.entries(actions).map(([commandId, handler]) => (
            <OwnedAction
              key={commandId}
              commandId={own(commandId)}
              onAction={(input) => {
                // Read live: a result replaced since the last render refuses the old id.
                reconcile();
                if (input.commandId === own(commandId)) return handler();
              }}
            />
          ))}
          <Dialog
            label="Tool result"
            title="Retained tool result"
            columns={context.viewport.columns}
            style={{
              layout: {
                height: { kind: "cells", value: Math.max(1, context.viewport.rows - 4) },
                overflow: "clip",
              },
            }}
            invokerId={composerId}
            dismissible
            closeOnEscape
            closeCommandId={own("results.close")}
            close={null}
          >
            <Stack direction="column" gap={0}>
              <Text text={message} />
              {captureNote ? <Text text={captureNote} /> : null}
              {diff ? (
                <Diff
                  id="retained-diff"
                  lines={diffPage(lines, offset, pageSize, left, contentColumns)}
                  mode={layout.mode}
                  focusCommandId={own("results.focus")}
                  copyCommandId={own("results.copy-patch")}
                  bindings={[
                    {
                      commandId: own("results.copy-patch"),
                      title: "Copy patch",
                      keyboardRoutes: [],
                      pointerRoutes: [{ gesture: "context", button: "secondary" }],
                    },
                    {
                      commandId: own("results.previous-hunk"),
                      title: "Previous hunk",
                      keyboardRoutes: [{ keys: ["["] }],
                      pointerRoutes: [],
                    },
                    {
                      commandId: own("results.next-hunk"),
                      title: "Next hunk",
                      keyboardRoutes: [{ keys: ["]"] }],
                      pointerRoutes: [],
                    },
                  ]}
                  previousHunkCommandId={own("results.previous-hunk")}
                  nextHunkCommandId={own("results.next-hunk")}
                  maxLines={pageSize}
                  columns={context.viewport.columns}
                  label="File edit diff"
                />
              ) : (
                <Text text={lines.slice(offset, offset + pageSize).join("\n")} />
              )}
              {diff ? (
                <Stack direction="column" gap={0}>
                  <Text text={`${layout.mode} · patch line ${offset + 1} · column ${left + 1}`} />
                  <Stack direction="row" gap={1}>
                    <Button
                      variant="ghost"
                      {...ONE_ROW_BUTTON}
                      label="Previous hunk"
                      commandId={own("results.previous-hunk")}
                      disabled={!hunks.some((line) => line < offset)}
                    />
                    <Button
                      variant="ghost"
                      {...ONE_ROW_BUTTON}
                      label="Next hunk"
                      commandId={own("results.next-hunk")}
                      disabled={!hunks.some((line) => line > offset)}
                    />
                  </Stack>
                  <Stack direction="row" gap={1}>
                    <Button
                      variant="ghost"
                      {...ONE_ROW_BUTTON}
                      label={preferSplit ? "Use unified" : "Use side-by-side"}
                      commandId={own("results.mode")}
                    />
                    <Button
                      variant="ghost"
                      {...ONE_ROW_BUTTON}
                      label="Left"
                      commandId={own("results.left")}
                      disabled={left === 0}
                    />
                    <Button
                      variant="ghost"
                      {...ONE_ROW_BUTTON}
                      label="Right"
                      commandId={own("results.right")}
                    />
                  </Stack>
                  <Stack direction="row" gap={1}>
                    <Button
                      variant="primary"
                      {...ONE_ROW_BUTTON}
                      label="Copy patch"
                      commandId={own("results.copy-patch")}
                      disabled={!copy}
                    />
                    <Button
                      variant="secondary"
                      {...ONE_ROW_BUTTON}
                      label="Copy new hunk source"
                      commandId={own("results.copy-source")}
                      disabled={!copy || newHunkSource(lines, hunks, offset) === undefined}
                    />
                  </Stack>
                  {copyNote ? <Text text={copyNote} /> : null}
                </Stack>
              ) : null}
              {lines.length > pageSize ? (
                <Stack direction="row" gap={1}>
                  <Button
                    variant="ghost"
                    {...ONE_ROW_BUTTON}
                    label="Previous result page"
                    commandId={own("results.previous")}
                    disabled={offset === 0}
                  />
                  <Text
                    text={`Lines ${offset + 1}–${Math.min(lines.length, offset + pageSize)}/${lines.length}`}
                  />
                  <Button
                    variant="ghost"
                    {...ONE_ROW_BUTTON}
                    label="Next result page"
                    commandId={own("results.next")}
                    disabled={offset + pageSize >= lines.length}
                  />
                </Stack>
              ) : null}
              <Button
                variant="secondary"
                {...ONE_ROW_BUTTON}
                label="Close result"
                commandId={own("results.close")}
              />
            </Stack>
          </Dialog>
        </>
      );
    },
  });
  const actions: Record<string, () => void | Promise<void>> = {
    "results.focus": () => source.invalidate(),
    "results.previous-hunk": () => navigateHunk(-1),
    "results.next-hunk": () => navigateHunk(1),
    "results.mode": () => {
      preferSplit = !preferSplit;
      source.invalidate();
    },
    "results.left": () => {
      left = Math.max(0, left - contentColumns);
      source.invalidate();
    },
    "results.right": () => {
      if (left < diffPageWidth(lines, offset, pageSize)) {
        left += contentColumns;
        source.invalidate();
      }
    },
    "results.copy-patch": () => copyContent("patch"),
    "results.copy-source": () => copyContent("source"),
    "results.close": () => {
      open = false;
      revision++;
      lines = [];
      source.invalidate();
    },
    "results.previous": () => {
      reconcile();
      if (open) {
        offset = Math.max(0, offset - pageSize);
        source.invalidate();
      }
    },
    "results.next": () => {
      reconcile();
      if (open && offset + pageSize < lines.length) {
        offset += pageSize;
        source.invalidate();
      }
    },
  };
  return {
    source,
    isOpen() {
      reconcile();
      return open;
    },
    async show(entry: RuntimeTranscriptEntry) {
      if (disposed || !entry.original || !peer.getSessionOriginal || !getContext()) return;
      owner = getContext();
      const captured = ++revision;
      const current = () => {
        reconcile();
        return !disposed && open && captured === revision;
      };
      open = true;
      offset = 0;
      lines = [];
      diff = false;
      captureNote = "";
      hunks = [];
      patch = "";
      left = 0;
      copyNote = "";
      message = "Loading retained original; the producer is not rerun.";
      source.invalidate();
      try {
        const { submissionId, effectId } = entry.original;
        const value = await peer.getSessionOriginal(submissionId, effectId);
        if (!current()) return;
        captureNote = originalCaptureNote(value);
        if (value["status"] !== "available") {
          message =
            value["status"] === "expired"
              ? "Original expired; history and receipts remain."
              : "Original unavailable.";
          return;
        }
        if (typeof value["text"] !== "string") throw new Error("invalid original");
        let text = value["text"];
        let partial = value["truncated"] === true;
        const total = value["totalBytes"];
        if (
          partial &&
          peer.getSessionOriginalRange &&
          typeof total === "number" &&
          Number.isSafeInteger(total) &&
          total > 0 &&
          total <= 1_048_576
        ) {
          const chunks: Buffer[] = [];
          for (let start = 0; start < total;) {
            const part = await peer.getSessionOriginalRange(
              submissionId,
              effectId,
              start,
              Math.min(8192, total - start),
            );
            if (!current()) return;
            captureNote = originalCaptureNote(part, captureNote);
            if (part["status"] !== "available") {
              message =
                part["status"] === "expired"
                  ? "Original expired; history and receipts remain."
                  : "Original unavailable.";
              return;
            }
            if (
              part["offset"] !== start ||
              part["totalBytes"] !== total ||
              typeof part["base64"] !== "string"
            )
              throw new Error("invalid original range");
            const bytes = Buffer.from(part["base64"], "base64");
            if (bytes.length === 0 || bytes.length > Math.min(8192, total - start))
              throw new Error("nonprogressing original range");
            chunks.push(bytes);
            start += bytes.length;
          }
          text = Buffer.concat(chunks).toString("utf8");
          partial = false;
        }
        if (!partial) {
          const original: unknown = JSON.parse(text);
          if (original && typeof original === "object" && "result" in original) {
            const result = original.result;
            if (
              result &&
              typeof result === "object" &&
              "diff" in result &&
              typeof result.diff === "string"
            ) {
              text = result.diff;
              diff = true;
              patch = text;
            }
          }
        }
        lines = text.split("\n");
        hunks = diff ? diffHunks(lines) : [];
        message = partial
          ? "Truncated stored original preview; remaining bytes are not available in this view."
          : text.length === 0
            ? "Stored original is empty (0 bytes)."
            : "Stored original; producer not rerun.";
      } catch {
        if (current()) {
          message = "Original unavailable; retrieval failed.";
          lines = [];
        }
      } finally {
        if (current()) source.invalidate();
      }
    },
    dispose() {
      disposed = true;
      revision++;
      source.dispose();
    },
  };
}
