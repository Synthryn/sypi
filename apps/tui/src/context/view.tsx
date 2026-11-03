/** @jsxImportSource sytui */
import { type UIActionContext, type UIElement } from "sytui";
import { createStateSource } from "../presentation/state-source.ts";
import { Button, Dialog, RichText, ScrollArea, Stack, Text, createActionBinding } from "sytui/ui";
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
  const source = createStateSource({
    initialState: null,
    render: (_revision, context) => {
      reconcile();
      if (!state || state.state !== "awaiting-consent" || !state.offer) return <Stack />;
      const offer = state.offer;
      const columns = context?.viewport.columns ?? 80;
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
      // SYTUI-3131: retain native Dialog until framework Dialog preserves invokerId.
      return (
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
                height: { kind: "cells", value: Math.max(8, (context?.viewport.rows ?? 24) - 8) },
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
                    value: Math.max(3, (context?.viewport.rows ?? 24) - 14),
                  },
                },
              }}
            >
              <RichText
                columns={Math.max(1, columns - 6)}
                wrap
                blocks={[
                  { kind: "paragraph", text: `${contextUsage(state)} · ${offer.capacity.trigger}` },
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
      );
    },
  });
  const actions: Record<string, (input?: UIActionContext) => Promise<void>> = {};
  actions["context.stop"] = async (input) => {
    reconcile();
    if (
      !input ||
      input.commandId !== "context.stop" ||
      !["keyboard", "pointer"].includes(input.inputRoute) ||
      !state?.offer ||
      state.state !== "awaiting-consent"
    )
      return;
    const button = Button({ id: node("stop"), label: "Stop task" });
    const contains = (element: UIElement): boolean =>
      element.props["id"] === input.nodeId || element.children.some(contains);
    if (
      input.nodeId !== ids.get("stop-keys") &&
      input.nodeId !== ids.get("dialog") &&
      !contains(button)
    )
      return;
    const stop = options.stop();
    if (!stop.disabled) stop.action();
  };
  for (const choice of ["once", "decline", "settings", "send-unchanged"] as const) {
    actions[`context.${choice}`] = async (input) => {
      reconcile();
      if (
        !input ||
        input.commandId !== `context.${choice}` ||
        !["keyboard", "pointer"].includes(input.inputRoute) ||
        input.nodeId !== ids.get(choice) ||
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
    };
  }
  return {
    source,
    actions,
    refresh,
    usage() {
      reconcile();
      return state ? contextUsage(state) : "Context unknown · limit unknown";
    },
    dispose() {
      disposed = true;
      generation++;
      ids.clear();
      source.dispose();
    },
  };
}
