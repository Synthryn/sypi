/** @jsxImportSource sytui */
import {
  createAppSource,
  createControllerSource,
  createInputRef,
  type UIActionContext,
} from "sytui";
import { Button, CodeBlock, Dialog, Input, Stack, Text, TextInputController } from "sytui/ui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { allocateNodeId } from "../presentation/node-id.ts";

type Peer = Pick<
  RemoteProfilePeer,
  | "getSessionOriginal"
  | "pinSessionOriginal"
  | "getSessionOriginalLifetime"
  | "getOriginalRetentionSettings"
  | "setOriginalRetentionSettings"
>;

/** Stored bytes only: opening, pinning and changing retention never runs the producer. */
export function createOriginalOutputs(peer: Peer, getContext: () => string | undefined) {
  const submission = new TextInputController({ maxLength: 256 });
  const effect = new TextInputController({ maxLength: 256 });
  const days = new TextInputController({ maxLength: 5 });
  const inputs = { submission, effect, days };
  const refs = {
    submission: createInputRef(submission),
    effect: createInputRef(effect),
    days: createInputRef(days),
  };
  let context = getContext();
  let open = false;
  let pending = false;
  let disposed = false;
  let revision = 0;
  let settingsRevision: number | undefined;
  let selected: { submissionId: string; effectId: string; pinned: boolean } | undefined;
  let message = "Enter the request and tool-call IDs to retrieve stored original bytes.";
  let text = "";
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
      revision++;
      ids.clear();
    }
  }
  const appSource = createAppSource({
    initialState: null,
    render: (_state, renderContext) => {
      reconcile();
      if (!open) return <Stack />;
      return (
        <Dialog
          label="Original outputs"
          title="Original outputs"
          columns={renderContext?.viewport.columns ?? 80}
        >
          <Stack direction="column" gap={0}>
            <Text text="Only original bytes expire. History and receipts are kept. Active work and pinned originals are protected." />
            {refs.submission.attach(<Input label="Request ID" controller={submission} />)}
            {refs.effect.attach(<Input label="Tool-call ID" controller={effect} />)}
            <Button
              id={node("read")}
              label="Read original"
              commandId="originals.read"
              disabled={pending || !context}
            />
            <Text text={message} />
            {text ? (
              <CodeBlock
                code={text}
                columns={Math.max(1, (renderContext?.viewport.columns ?? 80) - 4)}
                wrap
                showLineNumbers={false}
              />
            ) : null}
            {selected ? (
              <Button
                id={node("pin")}
                label={selected.pinned ? "Unpin original" : "Pin original"}
                commandId="originals.pin"
                disabled={pending}
              />
            ) : null}
            {refs.days.attach(<Input label="Original retention days" controller={days} />)}
            <Button
              id={node("save")}
              label="Save retention days"
              commandId="originals.save"
              disabled={pending || settingsRevision === undefined}
            />
            <Button id={node("close")} label="Close originals" commandId="originals.close" />
          </Stack>
        </Dialog>
      );
    },
  });
  const source = createControllerSource({ source: appSource, controllers: inputs });
  function trusted(action: UIActionContext | undefined, command: string) {
    reconcile();
    return (
      !disposed &&
      !!context &&
      action?.commandId === `originals.${command}` &&
      action.nodeId === ids.get(command) &&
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
      }
    } finally {
      if (current()) {
        pending = false;
        source.invalidate();
      }
    }
  }
  const actions: Record<string, (action?: UIActionContext) => void | Promise<void>> = {
    "originals.open": async (action) => {
      if (!trusted(action, "open") || pending) return;
      open = true;
      text = "";
      selected = undefined;
      source.invalidate();
      await run(async (current) => {
        const settings = await peer.getOriginalRetentionSettings?.();
        if (!current() || !settings) return;
        settingsRevision = settings.revision;
        days.setValue(String(settings.retentionDays));
      });
    },
    "originals.close": (action) => {
      if (trusted(action, "close")) {
        open = false;
        revision++;
        pending = false;
        text = "";
        selected = undefined;
        source.invalidate();
      }
    },
    "originals.read": async (action) => {
      if (!trusted(action, "read") || !open || pending || !peer.getSessionOriginal) return;
      const read = peer.getSessionOriginal.bind(peer);
      const submissionId = submission.snapshot.value;
      const effectId = effect.snapshot.value;
      text = "";
      selected = undefined;
      await run(async (current) => {
        const value = await read(submissionId, effectId);
        if (!current()) return;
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
        text = value["text"];
        message = value["truncated"] ? "Stored original preview (partial)." : "Stored original.";
        const lifetime = await peer.getSessionOriginalLifetime?.(submissionId, effectId);
        if (current() && lifetime?.["status"] === "available")
          selected = { submissionId, effectId, pinned: lifetime["pinned"] === true };
      });
    },
    "originals.pin": async (action) => {
      if (!trusted(action, "pin") || !open || pending || !selected || !peer.pinSessionOriginal)
        return;
      const pin = peer.pinSessionOriginal.bind(peer);
      const target = selected;
      await run(async (current) => {
        const value = await pin(target.submissionId, target.effectId, !target.pinned);
        if (!current()) return;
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
    "originals.save": async (action) => {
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
  return {
    source,
    actions,
    entry() {
      reconcile();
      return (
        <Button
          id={node("open")}
          label="Original outputs"
          commandId="originals.open"
          disabled={!context}
        />
      );
    },
    dispose() {
      disposed = true;
      revision++;
      source.dispose();
      for (const controller of Object.values(inputs)) controller.dispose();
    },
  };
}
