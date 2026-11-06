/** @jsxImportSource @sytui/react */
import {
  Button,
  CodeBlock,
  Dialog,
  Input,
  ScrollArea,
  Stack,
  Text,
  type UIActionContext,
} from "@sytui/react";
import { TextInputController } from "sytui/ui";
import { createReactView } from "../presentation/react-bridge.tsx";
import { OwnedAction, boundCommand } from "../presentation/owned-actions.tsx";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { originalCaptureNote } from "./original-capture.ts";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";

type Peer = Pick<
  RemoteProfilePeer,
  | "getSessionOriginal"
  | "getSessionOriginalRange"
  | "pinSessionOriginal"
  | "getSessionOriginalLifetime"
  | "getOriginalRetentionSettings"
  | "setOriginalRetentionSettings"
>;

const WINDOW_BYTES = 8192;

function windowMessage(start: number, end: number, total: number): string {
  return `Bytes ${start}–${end} of ${total} · one stored JSON window · producer not rerun`;
}

/** Stored bytes only: opening, pinning and changing retention never runs the producer. */
export function createOriginalOutputs(peer: Peer, getContext: () => string | undefined) {
  const submission = new TextInputController({ maxLength: 256 });
  const effect = new TextInputController({ maxLength: 256 });
  const days = new TextInputController({ maxLength: 5 });
  let referenceRevision = 0;
  let requestValue = submission.snapshot.value;
  let effectValue = effect.snapshot.value;
  const referenceChanged = () => {
    const request = submission.snapshot.value;
    const call = effect.snapshot.value;
    if (request === requestValue && call === effectValue) return;
    requestValue = request;
    effectValue = call;
    referenceRevision++;
  };
  const unsubscribeSubmission = submission.subscribe(referenceChanged);
  const unsubscribeEffect = effect.subscribe(referenceChanged);
  const inputs = { submission, effect, days };
  let context = getContext();
  let open = false;
  let pending = false;
  let disposed = false;
  let revision = 0;
  let contextEpoch = 0;
  let settingsRevision: number | undefined;
  let selected: { submissionId: string; effectId: string; pinned: boolean } | undefined;
  let message = "Enter the request and tool-call IDs to retrieve stored original bytes.";
  let text = "";
  let encodingNote = "";
  let captureNote = "";
  /** One displayed byte window of a partial original; never accumulated. */
  let window:
    | { submissionId: string; effectId: string; start: number; end: number; total: number }
    | undefined;
  const ids = new Map<string, string>();
  function node(command: string) {
    let id = ids.get(command);
    if (!id) {
      id = allocateNodeId();
      ids.set(command, id);
    }
    return id;
  }
  function reconcile() {
    const next = getContext();
    if (context !== next) {
      context = next;
      open = false;
      pending = false;
      selected = undefined;
      text = "";
      window = undefined;
      encodingNote = "";
      captureNote = "";
      revision++;
      contextEpoch++;
      ids.clear();
      // A host render can reconcile; the memoized view only learns of it through its own source.
      queueMicrotask(() => {
        if (!disposed) source.invalidate();
      });
    }
  }
  /** The id a control of this context owns; a replaced context refuses the old ids. */
  const own = (command: string) => boundCommand(`originals.${command}`, contextEpoch);
  const source = createReactView({
    initialState: null,
    controllers: inputs,
    render: (_state, renderContext) => {
      reconcile();
      if (!open) return <Stack />;
      return (
        <>
          {(["read", "previous", "next", "pin", "save", "close"] as const).map((command) => (
            <OwnedAction
              key={command}
              commandId={own(command)}
              onAction={actions[`originals.${command}` as const]}
            />
          ))}
          <Dialog
            label="Original outputs"
            title="Original outputs"
            className="col bg-surface border-border rounded-lg"
            columns={renderContext.viewport.columns}
          >
            <Stack direction="column" gap={0}>
              <Text text="Only original bytes expire. History and receipts are kept. Active work and pinned originals are protected." />
              {<Input label="Request ID" controller={submission} />}
              {<Input label="Tool-call ID" controller={effect} />}
              <Button
                id={node("read")}
                label="Read original"
                commandId={own("read")}
                disabled={pending || !context}
              />
              <Text text={message} />
              {encodingNote ? <Text text={encodingNote} /> : null}
              {captureNote ? <Text text={captureNote} /> : null}
              {text ? (
                // A stored window can be taller than the dialog; bound it so controls stay reachable.
                <ScrollArea
                  followEnd={false}
                  id={node("content")}
                  label="Stored original content"
                  style={{
                    layout: {
                      height: {
                        kind: "cells",
                        value: Math.max(3, renderContext.viewport.rows - 24),
                      },
                    },
                  }}
                >
                  <CodeBlock
                    code={text}
                    columns={Math.max(1, renderContext.viewport.columns - 6)}
                    wrap
                    showLineNumbers={false}
                  />
                </ScrollArea>
              ) : null}
              {window && peer.getSessionOriginalRange ? (
                <Stack direction="row" gap={1}>
                  <Button
                    id={node("previous")}
                    label="Previous byte window"
                    commandId={own("previous")}
                    disabled={pending || window.start === 0}
                  />
                  <Button
                    id={node("next")}
                    label="Next byte window"
                    commandId={own("next")}
                    disabled={pending || window.end >= window.total}
                  />
                </Stack>
              ) : null}
              {selected ? (
                <Button
                  id={node("pin")}
                  label={selected.pinned ? "Unpin original" : "Pin original"}
                  commandId={own("pin")}
                  disabled={pending}
                />
              ) : null}
              {<Input label="Original retention days" controller={days} />}
              <Button
                id={node("save")}
                label="Save retention days"
                commandId={own("save")}
                disabled={pending || settingsRevision === undefined}
              />
              <Button id={node("close")} label="Close originals" commandId={own("close")} />
            </Stack>
          </Dialog>
        </>
      );
    },
  });
  function trusted(action: UIActionContext | undefined, command: string) {
    reconcile();
    return (
      !disposed &&
      !!context &&
      action?.commandId === own(command) &&
      (action.inputRoute === "pointer" || action.inputRoute === "keyboard")
    );
  }
  async function run(operation: (current: () => boolean) => Promise<void>) {
    const owner = context;
    const captured = ++revision;
    pending = true;
    const current = () => {
      reconcile();
      return !disposed && open && context === owner && revision === captured;
    };
    try {
      await operation(current);
    } catch {
      if (current()) {
        message = "Original output action failed. Refresh before retrying.";
        text = "";
        selected = undefined;
        window = undefined;
        encodingNote = "";
      }
    } finally {
      if (current()) {
        pending = false;
        source.invalidate();
      }
    }
  }
  const actions = {
    "originals.open": async (action: UIActionContext) => {
      if (!trusted(action, "open") || pending) return;
      open = true;
      text = "";
      captureNote = "";
      selected = undefined;
      source.invalidate();
      await run(async (current) => {
        const settings = await peer.getOriginalRetentionSettings?.();
        if (!current() || !settings) return;
        settingsRevision = settings.revision;
        days.setValue(String(settings.retentionDays));
      });
    },
    "originals.close": (action: UIActionContext) => {
      if (trusted(action, "close")) {
        open = false;
        revision++;
        pending = false;
        text = "";
        selected = undefined;
        window = undefined;
        encodingNote = "";
        source.invalidate();
      }
    },
    "originals.read": async (action: UIActionContext) => {
      if (!trusted(action, "read") || !open || pending || !peer.getSessionOriginal) return;
      const read = peer.getSessionOriginal.bind(peer);
      const submissionId = submission.snapshot.value;
      const effectId = effect.snapshot.value;
      const reference = referenceRevision;
      text = "";
      selected = undefined;
      window = undefined;
      encodingNote = "";
      captureNote = "";
      await run(async (current) => {
        const value = await read(submissionId, effectId);
        if (!current()) return;
        if (reference !== referenceRevision) {
          message = "Reference changed; read the current reference explicitly.";
          return;
        }
        captureNote = originalCaptureNote(value);
        if (value["status"] === "expired") {
          message =
            "Original expired. Stored bytes were removed; history and receipts remain. The producer was not rerun.";
          return;
        }
        if (value["status"] !== "available") {
          message = "Original unavailable.";
          return;
        }
        if (typeof value["text"] !== "string") throw new Error("invalid original text");
        const stagedText = value["text"];
        const total = value["totalBytes"];
        const truncated = value["truncated"] === true;
        const lifetime = await peer.getSessionOriginalLifetime?.(submissionId, effectId);
        if (!current()) return;
        if (reference !== referenceRevision) {
          message = "Reference changed; read the current reference explicitly.";
          return;
        }
        text = stagedText;
        if (truncated && typeof total === "number" && Number.isSafeInteger(total)) {
          const end = Buffer.byteLength(text, "utf8");
          window = { submissionId, effectId, start: 0, end, total };
          message = windowMessage(0, end, total);
        } else message = truncated ? "Stored original preview (partial)." : "Stored original.";
        if (lifetime?.["status"] === "available")
          selected = { submissionId, effectId, pinned: lifetime["pinned"] === true };
      });
    },
    "originals.previous": (action: UIActionContext) => moveWindow(action, "previous"),
    "originals.next": (action: UIActionContext) => moveWindow(action, "next"),
    "originals.pin": async (action: UIActionContext) => {
      if (!trusted(action, "pin") || !open || pending || !selected || !peer.pinSessionOriginal)
        return;
      const pin = peer.pinSessionOriginal.bind(peer);
      const target = selected;
      await run(async (current) => {
        const value = await pin(target.submissionId, target.effectId, !target.pinned);
        if (!current()) return;
        captureNote = originalCaptureNote(value, captureNote);
        if (value["status"] === "pinned" || value["status"] === "unpinned") {
          selected = { ...target, pinned: value["status"] === "pinned" };
          message = selected.pinned
            ? "Original pinned; it will not expire."
            : "Original unpinned; normal retention applies.";
        } else {
          selected = undefined;
          text = "";
          message =
            value["status"] === "expired"
              ? "Original expired; pinning cannot restore bytes."
              : "Original unavailable.";
        }
      });
    },
    "originals.save": async (action: UIActionContext) => {
      if (
        !trusted(action, "save") ||
        !open ||
        pending ||
        settingsRevision === undefined ||
        !peer.setOriginalRetentionSettings
      )
        return;
      const save = peer.setOriginalRetentionSettings.bind(peer);
      const expected = settingsRevision;
      await run(async (current) => {
        const result = await save(expected, Number(days.snapshot.value));
        if (!current()) return;
        settingsRevision = result["revision"] as number;
        days.setValue(String(result["retentionDays"] as number));
        message =
          result["status"] === "updated"
            ? "Retention saved. Applies at the next maintenance boundary; expired bytes cannot be restored."
            : "Retention changed elsewhere; current value reloaded.";
      });
    },
  };
  async function moveWindow(action: UIActionContext | undefined, direction: "previous" | "next") {
    if (!trusted(action, direction) || !open || pending || !window || !peer.getSessionOriginalRange)
      return;
    const range = peer.getSessionOriginalRange.bind(peer);
    const from = window;
    const start = direction === "next" ? from.end : Math.max(0, from.start - WINDOW_BYTES);
    if (start >= from.total || (direction === "previous" && from.start === 0)) return;
    const length = Math.min(WINDOW_BYTES, from.total - start);
    await run(async (current) => {
      const value = await range(from.submissionId, from.effectId, start, length);
      if (!current()) return;
      captureNote = originalCaptureNote(value, captureNote);
      if (value["status"] !== "available") {
        window = undefined;
        encodingNote = "";
        text = "";
        selected = undefined;
        message =
          value["status"] === "expired"
            ? "Original expired. Stored bytes were removed; history and receipts remain. The producer was not rerun."
            : "Original unavailable.";
        return;
      }
      const base64 = value["base64"];
      const byteLength = value["byteLength"];
      if (typeof base64 !== "string" || typeof byteLength !== "number" || byteLength < 1)
        throw new Error("invalid original range");
      const bytes = Buffer.from(base64, "base64");
      window = { ...from, start, end: start + byteLength };
      encodingNote = "";
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        message = windowMessage(start, start + byteLength, from.total);
      } catch {
        // Window edges can split a multi-byte character; show the exact stored bytes instead.
        text = base64;
        message = windowMessage(start, start + byteLength, from.total);
        encodingNote = "Window splits a UTF-8 character · showing base64 of stored bytes";
      }
    });
  }
  return {
    source,
    isOpen() {
      reconcile();
      return open;
    },
    entry() {
      reconcile();
      return (
        <>
          <OwnedAction commandId={own("open")} onAction={actions["originals.open"]} />
          <Button
            id={node("open")}
            label="Original outputs"
            commandId={own("open")}
            disabled={!context}
            variant="ghost"
            className="border-0 rounded-none fg-muted"
            {...ONE_ROW_BUTTON}
          >
            Originals
          </Button>
        </>
      );
    },
    dispose() {
      disposed = true;
      revision++;
      unsubscribeSubmission();
      unsubscribeEffect();
      source.dispose();
      for (const controller of Object.values(inputs)) controller.dispose();
    },
  };
}
