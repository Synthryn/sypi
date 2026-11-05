/** @jsxImportSource @sytui/react */
import {
  Button,
  Dialog,
  RichText,
  ScrollArea,
  Stack,
  Text,
  type UIActionContext,
} from "@sytui/react";
import { createActionBinding } from "sytui/ui";
import { createReactView } from "../presentation/react-bridge.tsx";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type {
  ContextReadback,
  CompactionChoice,
} from "../../../../packages/runtime/src/context/compaction.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { HOST_CHROME_STYLE } from "../presentation/host-chrome.ts";

export function contextUsage(state: ContextReadback): string {
  const c = state.capacity;
  return `Context ${state.state} · ${c.input.status}: ${c.input.tokens ?? "unknown"}/${c.inputAllowance ?? "unknown"} tokens · ${c.ratio === null ? "unknown" : `${Math.round(c.ratio * 100)}%`}`;
}

const trusted = (input: UIActionContext, commandId: string) =>
  input.commandId === commandId && ["keyboard", "pointer"].includes(input.inputRoute);

export function createContextView(options: {
  peer: Partial<Pick<RemoteProfilePeer, "getContextState" | "decideContextConsent">>;
  identity(): { key: string; profileId: string } | undefined;
  settings(): void | Promise<void>;
  stop(): { disabled: boolean; action(): void };
}) {
  let owner = "";
  let generation = 0;
  let readRevision = 0;
  let state: ContextReadback | null = null;
  let pending = false;
  let message = "";
  let disposed = false;
  const ids = new Map<string, string>();
  const node = (key: string) => {
    let id = ids.get(key);
    if (!id) {
      id = allocateNodeId();
      ids.set(key, id);
    }
    return id;
  };
  function reconcile() {
    const next = options.identity()?.key ?? "";
    if (next === owner) return;
    owner = next;
    generation++;
    state = null;
    pending = false;
    message = "";
    ids.clear();
    if (next) void refresh();
  }
  async function refresh() {
    const identity = options.identity();
    const captured = generation;
    if (!identity || !options.peer.getContextState) return;
    const read = ++readRevision;
    try {
      const next = await options.peer.getContextState(identity.profileId);
      reconcile();
      if (disposed || captured !== generation || read !== readRevision) return;
      state = next;
      generation++;
      ids.clear();
      pending = false;
      message = "";
    } catch (error) {
      if (captured === generation) message = `Context readback unavailable: ${String(error)}`;
    }
    source.invalidate();
  }
  const source = createReactView({
    initialState: 0,
    render: (_revision, context) => {
      reconcile();
      if (!state || state.state !== "awaiting-consent" || !state.offer) return <Stack />;
      const offer = state.offer;
      const columns = context.viewport.columns;
      const compact = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
      const stop = options.stop();
      const button = (choice: CompactionChoice, label: string) => (
        <Button
          id={node(choice)}
          commandId={`context.${choice}`}
          label={label}
          disabled={pending}
          style={compact}
        />
      );
      return (
        <>
          <ContextActions key={generation} />
          <Dialog
            id={node("dialog")}
            label="Context compaction"
            title="Context compaction"
            columns={columns}
            dismissible
            closeOnEscape
            closeOnOutsideClick={false}
            closeCommandId="context.stop"
            close={null}
          >
            <Stack
              direction="column"
              gap={0}
              id={node("stop-keys")}
              bindings={[
                createActionBinding({
                  commandId: "context.stop",
                  title: "Stop current task",
                  disabled: stop.disabled,
                  keyboardRoutes: [{ keys: ["Escape"] }],
                  pointerRoutes: [],
                }),
              ]}
              style={{
                paint: HOST_CHROME_STYLE.paint,
                layout: {
                  height: { kind: "cells", value: Math.max(8, context.viewport.rows - 8) },
                },
              }}
            >
              <ScrollArea
                followEnd={false}
                id={node("details")}
                label="Compaction details"
                style={{
                  layout: {
                    height: {
                      kind: "cells",
                      value: Math.max(3, context.viewport.rows - 14),
                    },
                  },
                }}
              >
                <RichText
                  columns={Math.max(1, columns - 6)}
                  wrap
                  blocks={[
                    {
                      kind: "paragraph",
                      text: `${contextUsage(state)} · ${offer.capacity.trigger}`,
                    },
                    {
                      kind: "paragraph",
                      text:
                        offer.capacity.trigger === "known-overflow"
                          ? "Blocked: known context overflow. Sending unchanged is not permitted."
                          : state.reason,
                    },
                    {
                      kind: "paragraph",
                      text: `${offer.plan.method === "summary" ? `Summary by ${offer.plan.model}` : "Truncation"} · ${offer.plan.boundary}. Keep: ${offer.retainedRecordIds.join(", ") || "none"}. Replace: ${offer.removedRecordIds.join(", ") || "none"}.`,
                    },
                    {
                      kind: "paragraph",
                      text: `Referenced originals: ${offer.originals.map((o) => `${o.scope.submissionId}/${o.effectId} (${o.expired ? "expired" : o.expiresAt === null ? "expiry unknown" : `expires ${new Date(o.expiresAt).toISOString()}`})`).join(", ") || "none"}. References do not pin originals; they still expire under normal retention. ${offer.disclosure}`,
                    },
                  ]}
                />
              </ScrollArea>
              <Stack direction="row" gap={1}>
                {button("once", "Once")}
                {button("decline", "Decline")}
                {button("settings", "Settings")}
                <Button
                  id={node("stop")}
                  commandId="context.stop"
                  label="Stop task"
                  disabled={stop.disabled}
                  style={compact}
                />
              </Stack>
              {offer.capacity.trigger === "estimated-overflow"
                ? button("send-unchanged", "Send unchanged")
                : null}
              {message ? <Text text={message} /> : null}
            </Stack>
          </Dialog>
        </>
      );
    },
  });
  async function stopTask(input: UIActionContext) {
    reconcile();
    if (!trusted(input, "context.stop") || !state?.offer || state.state !== "awaiting-consent")
      return;
    const stop = options.stop();
    if (!stop.disabled) stop.action();
  }
  async function decide(choice: CompactionChoice, input: UIActionContext) {
    reconcile();
    if (
      !trusted(input, `context.${choice}`) ||
      pending ||
      !state?.offer ||
      state.state !== "awaiting-consent" ||
      !options.peer.decideContextConsent ||
      (choice === "send-unchanged" && state.capacity.trigger !== "estimated-overflow")
    )
      return;
    const captured = generation;
    const decisionOwner = owner;
    const target = {
      profileId: state.profileId,
      runId: state.runId,
      requestId: state.requestId,
      planId: state.offer.plan.id,
    };
    pending = true;
    source.invalidate();
    try {
      await options.peer.decideContextConsent(target, choice);
      reconcile();
      if (!disposed && decisionOwner === options.identity()?.key && choice === "settings")
        await options.settings();
    } catch (error) {
      if (captured === generation)
        message = `Decision outcome unconfirmed; reconciling trusted state. ${String(error)}`;
    }
    if (captured === generation) await refresh();
  }
  /** The offer's commands live exactly as long as this generation's offer is mounted. */
  function ContextActions() {
    return (
      <>
        <OwnedAction commandId="context.stop" onAction={stopTask} />
        {(["once", "decline", "settings", "send-unchanged"] as const).map((choice) => (
          <OwnedAction
            key={choice}
            commandId={`context.${choice}`}
            onAction={(input) => decide(choice, input)}
          />
        ))}
      </>
    );
  }
  return {
    source,
    refresh,
    isOpen() {
      reconcile();
      return !!state?.offer && state.state === "awaiting-consent";
    },
    usage() {
      reconcile();
      return state ? contextUsage(state) : "Context unknown · limit unknown";
    },
    /** Whole-number context fill from the last trusted readback; `undefined` while unknown. */
    percent(): number | undefined {
      reconcile();
      const ratio = state?.capacity.ratio;
      return ratio === null || ratio === undefined ? undefined : Math.round(ratio * 100);
    },
    dispose() {
      disposed = true;
      generation++;
      ids.clear();
      source.dispose();
    },
  };
}
