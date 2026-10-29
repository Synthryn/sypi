/** @jsxImportSource sytui */
import { createAppSource } from "sytui";
import { Button, Dialog, Diff, Stack, Text } from "sytui/ui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { originalCaptureNote } from "../sessions/original-capture.ts";

/** Large results paginate at 80 logical lines, or sooner to fit the viewport. */
export const RESULT_PAGE_LINES = 80;
export function createResultView(
  peer: Pick<RemoteProfilePeer, "getSessionOriginal" | "getSessionOriginalRange">,
  getContext: () => string | undefined,
  composerId: string,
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
  function reconcile() {
    if (open && owner !== getContext()) {
      open = false;
      revision++;
      lines = [];
    }
  }
  const source = createAppSource({
    initialState: null,
    render: (_state, context) => {
      reconcile();
      if (!open) return <Stack />;
      pageSize = Math.max(1, Math.min(RESULT_PAGE_LINES, (context?.viewport.rows ?? 24) - 10));
      return (
        <Dialog
          label="Tool result"
          title="Retained tool result"
          columns={context?.viewport.columns ?? 80}
          invokerId={composerId}
          dismissible
          closeOnEscape
          closeCommandId="results.close"
          close={null}
        >
          <Stack direction="column" gap={0}>
            <Text text={message} />
            {captureNote ? <Text text={captureNote} /> : null}
            {diff ? (
              <Diff
                lines={lines}
                offsetRow={offset}
                maxLines={pageSize}
                columns={context?.viewport.columns ?? 80}
                label="File edit diff"
              />
            ) : (
              <Text text={lines.slice(offset, offset + pageSize).join("\n")} />
            )}
            {lines.length > pageSize ? (
              <Stack direction="row" gap={1}>
                <Button
                  label="Previous result page"
                  commandId="results.previous"
                  disabled={offset === 0}
                />
                <Text
                  text={`Lines ${offset + 1}–${Math.min(lines.length, offset + pageSize)}/${lines.length}`}
                />
                <Button
                  label="Next result page"
                  commandId="results.next"
                  disabled={offset + pageSize >= lines.length}
                />
              </Stack>
            ) : null}
            <Button label="Close result" commandId="results.close" />
          </Stack>
        </Dialog>
      );
    },
  });
  const actions = {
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
    actions,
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
            }
          }
        }
        lines = text.split("\n");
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
