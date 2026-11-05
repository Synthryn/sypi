/** @jsxImportSource @sytui/react */
import type { ReactNode } from "react";
import { Button, Dialog, Panel, RichText, Stack, Text, type UIActionContext } from "@sytui/react";
import { cx } from "sytui/ui";
import { createReactView } from "../presentation/react-bridge.tsx";
import { OwnedAction, boundCommand, trackGeneration } from "../presentation/owned-actions.tsx";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { UsageReadback } from "../../../../packages/runtime/src/usage/reported.ts";
import type { ContributorReadback } from "../../../../packages/runtime/src/usage/contributors.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import {
  subscriptionUsageText,
  type SubscriptionUsage,
} from "../../../../packages/protocol/src/subscription-usage.ts";

export interface SubscriptionObservation {
  readonly accountReference?: string;
  readonly usage: SubscriptionUsage | undefined;
}

export interface SavedUsageContext {
  readonly identity: EventHistoryIdentity;
  readonly profileId: string;
  readonly submissionId: string;
  readonly connection: string;
  readonly generation: string;
  readonly connected: boolean;
  readonly open: boolean;
  readonly invokerId?: string;
}
const labels: Readonly<Record<string, string>> = {
  inputTokens: "Input tokens",
  outputTokens: "Output tokens",
  totalTokens: "Total tokens",
  cachedInputTokens: "Cached input tokens",
  reasoningOutputTokens: "Reasoning output tokens",
  cacheCreationInputTokens: "Cache creation input tokens",
  cacheReadInputTokens: "Cache read input tokens",
  promptTokens: "Prompt tokens",
  candidateTokens: "Candidate tokens",
  cachedContentTokens: "Cached content tokens",
  thoughtTokens: "Thought tokens",
  toolUsePromptTokens: "Tool use prompt tokens",
  cacheWriteInputTokens: "Cache write input tokens",
  completionTokens: "Completion tokens",
  cachedPromptTokens: "Cached prompt tokens",
  reasoningTokens: "Reasoning tokens",
  cacheWritePromptTokens: "Cache write prompt tokens",
};
const key = (value: SavedUsageContext) =>
  JSON.stringify([
    value.identity.runtimeId,
    value.identity.historyId,
    value.identity.sessionId,
    value.profileId,
    value.submissionId,
    value.connection,
    value.generation,
    value.connected,
    value.open,
  ]);

/** Inspect saved provider receipts without replaying requests or deriving billing evidence. */
export function createSavedUsageView(
  initial: SavedUsageContext,
  peer: Pick<RemoteProfilePeer, "getSessionUsage"> &
    Partial<Pick<RemoteProfilePeer, "getSessionContributors">> & {
      getSubscriptionUsage?: () => Promise<SubscriptionObservation | undefined>;
    },
  onClose: () => void,
  renderTaskControls?: (columns: number) => ReactNode,
  dialogId = allocateNodeId(),
  now: () => number = Date.now,
  hostState: () => readonly unknown[] = () => [],
) {
  let context = { ...initial, identity: { ...initial.identity } };
  let selectedKey = key(initial);
  let generation = 0;
  // Advances when the host's state changes under the open view, so a handler retained from
  // before is refused instead of acting on the changed view.
  const hostGeneration = trackGeneration(hostState);
  const bound = (commandId: string) => boundCommand(commandId, generation + hostGeneration());
  let boundHostGeneration = 0;
  let disposed = false;
  let pending = false;
  let receipt: UsageReadback | null = null;
  let contributors: ContributorReadback | null = null;
  let subscriptionUsage: SubscriptionObservation | undefined;
  let subscriptionFailed = false;
  let requestPage = 0;
  let contributorPage = 0;
  let page = 0;
  let inspectedAt: string | null = null;
  let status = "Refresh to inspect saved receipts.";
  let actionFailed = false;
  const nodes = new Map<string, string>();
  const refresh = () => {
    if (!disposed) source.updateState((value) => value + 1);
  };
  function clear() {
    generation++;
    pending = false;
    receipt = null;
    contributors = null;
    subscriptionUsage = undefined;
    subscriptionFailed = false;
    requestPage = 0;
    contributorPage = 0;
    inspectedAt = null;
    page = 0;
    nodes.clear();
  }
  const source = createReactView({
    initialState: 0,
    render: (_revision, renderContext) => {
      boundHostGeneration = hostGeneration();
      const columns = renderContext.viewport.columns;
      const compact = columns <= 80 || renderContext.viewport.rows <= 24;
      const button = (action: string, label: string, disabled = false) => {
        let id = nodes.get(action);
        if (!id) {
          id = allocateNodeId();
          nodes.set(action, id);
        }
        return (
          <Button
            id={id}
            label={label}
            commandId={bound(`savedUsage.${action}`)}
            disabled={disabled}
            variant={
              action === "refresh" ? "primary" : action === "inspect" ? "secondary" : "ghost"
            }
            {...(compact
              ? {
                  // One-row rounded buttons draw their label twice on graphics routes; stay square.
                  className: "rounded-none",
                  style: {
                    layout: {
                      height: { kind: "cells" as const, value: 1 },
                      width: { kind: "cells" as const, value: label.length + 2 },
                      padding: 0,
                    },
                  },
                }
              : {})}
          >
            {label}
          </Button>
        );
      };
      const current = receipt?.calls[page];
      const request = contributors?.requests[requestPage];
      const contributor = request?.contributors[contributorPage];
      const paragraphs = current
        ? [
            `Inspect call ${page + 1} of ${receipt?.calls.length}: ${current.effectId}`,
            ...(current.purpose === "command-review"
              ? [
                  `Auxiliary command reviewer; captured model: ${current.reviewer?.modelReference ?? "unknown"}; selected provider: ${current.reviewer?.providerReference ?? "unknown"}`,
                ]
              : []),
            `Provider: ${current.call.provider}; request ${current.call.request}; outcome: ${current.outcome ?? "unknown"}; receipt: ${current.usageStatus}; result sequence: ${current.resultSequence ?? "unknown"}`,
            `Provider-reported API spend (USD): ${current.call.costUsd ?? "unknown"}`,
            ...Object.entries(labels)
              .filter(
                ([field]) =>
                  field in current.call ||
                  (current.call.provider === "chat-completions" &&
                    field === "cacheWritePromptTokens"),
              )
              .map(([field, label]) => {
                const value = Object.entries(current.call).find(([name]) => name === field)?.[1];
                return `Provider-reported ${label}: ${value ?? "unknown"}`;
              }),
          ]
        : ["No saved call loaded."];
      if (receipt) {
        const known = receipt.calls.filter((entry) => typeof entry.call.costUsd === "number");
        const total = known.reduce((sum, entry) => sum + (entry.call.costUsd ?? 0), 0);
        paragraphs.push(
          `Saved request API spend (USD): ${known.length ? total : "unknown"}${known.length < receipt.calls.length ? " · partial; missing receipt spend unknown" : ""}`,
        );
      }
      if (subscriptionUsage !== undefined || subscriptionFailed) {
        const account = subscriptionUsage?.accountReference;
        paragraphs.push(
          `${subscriptionFailed ? "stale; refresh failed. · " : ""}${account === undefined ? "" : `Current profile account ${account} observation (not this saved request): `}${subscriptionUsageText(subscriptionUsage?.usage, now())}`,
        );
      }
      return (
        <>
          {Object.entries(actions).map(([commandId, handler]) => (
            <OwnedAction
              key={commandId}
              commandId={bound(commandId)}
              onAction={async (input) => {
                try {
                  await handler(input);
                } catch {
                  actionFailed = true;
                  refresh();
                }
              }}
            />
          ))}
          <Dialog
            id={dialogId}
            label="Saved usage receipts"
            open={context.open}
            columns={columns}
            {...(context.invokerId === undefined ? {} : { invokerId: context.invokerId })}
            dismissible
            closeOnEscape
            closeOnOutsideClick={false}
            closeCommandId={bound("savedUsage.close")}
            close={null}
            className={cx(
              "col",
              compact ? "gap-0" : "gap-1",
              "bg-surface",
              "border-border",
              "rounded-lg",
            )}
          >
            <Panel
              label="Saved usage receipts"
              className={compact ? "col gap-0 p-1 bg-surface" : "col gap-1 p-1 bg-surface"}
            >
              {renderTaskControls?.(Math.max(1, columns - 4)) ?? null}
              <Text
                text={`Provider-reported native-request and auxiliary usage · not whole-system spend · ${context.submissionId}`}
                tone="accent"
              />
              <Stack direction="row" gap={1}>
                {button(
                  "refresh",
                  "Refresh",
                  !context.connected || pending || !context.profileId || !context.submissionId,
                )}
                {button(
                  "inspect",
                  "Inspect",
                  !context.connected ||
                    pending ||
                    !peer.getSessionContributors ||
                    !context.profileId ||
                    !context.submissionId,
                )}
                {button("close", "Close")}
              </Stack>
              <Stack direction="row" gap={1}>
                {button("previous", "Previous call", !receipt || page === 0)}
                {button("next", "Next call", !receipt || page + 1 >= receipt.calls.length)}
              </Stack>
              <Stack direction="row" gap={1}>
                {button("previousRequest", "Previous request", !request || requestPage === 0)}
                {button(
                  "nextRequest",
                  "Next request",
                  !contributors || requestPage + 1 >= contributors.requests.length,
                )}
              </Stack>
              <Stack direction="row" gap={1}>
                {button("firstContributor", "First", !contributor || contributorPage === 0)}
                {button(
                  "previousContributor",
                  "Previous contributor",
                  !contributor || contributorPage === 0,
                )}
                {button(
                  "nextContributor",
                  "Next contributor",
                  !request || contributorPage + 1 >= request.contributors.length,
                )}
                {button(
                  "lastContributor",
                  "Last",
                  !request || contributorPage + 1 >= request.contributors.length,
                )}
              </Stack>
              {!contributors && (
                <RichText
                  columns={Math.max(1, columns - 4)}
                  wrap
                  gap={compact ? 0 : 1}
                  blocks={[
                    {
                      kind: "paragraph",
                      text: "Account evidence, subscription allowance (5-hour/weekly), resets, API prices/spend and context capacity: unavailable unless separately reported below.",
                    },
                    {
                      kind: "paragraph",
                      text: !context.connected
                        ? "Disconnected; saved receipts unavailable."
                        : status,
                    },
                    ...(inspectedAt
                      ? [
                          {
                            kind: "paragraph" as const,
                            text: `Local inspection time: ${inspectedAt}. Not a billing or provider observation time.`,
                          },
                        ]
                      : []),
                  ]}
                />
              )}
              {!contributors && (
                <RichText
                  label="Inspect saved call"
                  columns={Math.max(1, columns - 4)}
                  wrap
                  gap={compact ? 0 : 1}
                  blocks={paragraphs.map((text) => ({ kind: "paragraph", text }))}
                />
              )}
              <RichText
                columns={Math.max(1, columns - 4)}
                wrap
                gap={compact ? 0 : 1}
                blocks={[
                  {
                    kind: "paragraph",
                    text: peer.getSessionContributors
                      ? "Inspect reads structure-only redacted contributors. Checksums are not content-integrity proof; no content or dollars."
                      : "Contributor inspection unavailable: unsupported peer.",
                  },
                  ...(contributors
                    ? [
                        {
                          kind: "paragraph" as const,
                          text: `Saved contributors: ${contributors.status}.`,
                        },
                        ...(contributors.requests.length === 0
                          ? [{ kind: "paragraph" as const, text: "No saved contributor requests." }]
                          : []),
                      ]
                    : []),
                  ...(request
                    ? [
                        {
                          kind: "paragraph" as const,
                          text: `Request ${requestPage + 1} of ${contributors?.requests.length}: ${request.effectId}; ${request.status}. Contributor ${request.contributors.length ? contributorPage + 1 : 0} of ${request.contributors.length}.`,
                        },
                        ...(contributor
                          ? [
                              {
                                kind: "paragraph" as const,
                                text: `${contributor.redacted.kind}; ${contributor.redacted.format}; sourceId: ${contributor.sourceId}; checksum: ${contributor.checksum}; content: redacted`,
                              },
                            ]
                          : [
                              {
                                kind: "paragraph" as const,
                                text: "No saved contributors for this request.",
                              },
                            ]),
                      ]
                    : []),
                ]}
              />
            </Panel>
          </Dialog>
        </>
      );
    },
  });
  function allowed(action: string, input: UIActionContext) {
    return (
      !disposed &&
      context.open &&
      input.commandId === bound(`savedUsage.${action}`) &&
      // Only this instance's own controls (as of the current selection) may drive it.
      (input.nodeId === "" ||
        input.nodeId === dialogId ||
        [...nodes.values()].includes(input.nodeId)) &&
      (input.inputRoute === "keyboard" || input.inputRoute === "pointer")
    );
  }
  async function read(input: UIActionContext) {
    if (
      !allowed("refresh", input) ||
      !context.connected ||
      pending ||
      !context.profileId ||
      !context.submissionId
    )
      return;
    const selected = context;
    generation++;
    contributors = null;
    const requestGeneration = generation;
    pending = true;
    status = "Reading saved receipts…";
    refresh();
    try {
      const result = await peer.getSessionUsage(selected.profileId, selected.submissionId);
      let subscription: SubscriptionObservation | undefined;
      let failed = false;
      try {
        subscription = await peer.getSubscriptionUsage?.();
      } catch {
        subscription = subscriptionUsage;
        failed = true;
      }
      if (disposed || generation !== requestGeneration) return;
      if (
        result.profileId !== selected.profileId ||
        result.submissionId !== selected.submissionId ||
        result.identity.runtimeId !== selected.identity.runtimeId ||
        result.identity.historyId !== selected.identity.historyId ||
        result.identity.sessionId !== selected.identity.sessionId
      ) {
        receipt = null;
        subscriptionUsage = undefined;
        subscriptionFailed = false;
        status = "Saved receipt identity mismatch; evidence unavailable.";
      } else {
        page = 0;
        receipt = result;
        subscriptionUsage = subscription;
        subscriptionFailed = failed;
        inspectedAt = new Date(now()).toISOString();
        status = `Saved receipts: ${result.status}. Counts are independent provider-reported fields, not additive billing totals.`;
      }
    } catch {
      if (!disposed && generation === requestGeneration) {
        status = "Saved receipts refresh failed; last known evidence is stale.";
        if (subscriptionUsage !== undefined) subscriptionFailed = true;
      }
    } finally {
      if (!disposed && generation === requestGeneration) {
        pending = false;
        refresh();
      }
    }
  }
  function dispose() {
    if (!disposed) {
      clear();
      disposed = true;
      source.dispose();
    }
  }
  function navigate(action: string, input: UIActionContext) {
    if (!allowed(action, input) || !contributors) return;
    const request = contributors.requests[requestPage];
    if (action === "previousRequest" && requestPage > 0) {
      requestPage--;
      contributorPage = 0;
    }
    if (action === "nextRequest" && requestPage + 1 < contributors.requests.length) {
      requestPage++;
      contributorPage = 0;
    }
    if (action === "firstContributor") contributorPage = 0;
    if (action === "previousContributor" && contributorPage > 0) contributorPage--;
    if (
      action === "nextContributor" &&
      request &&
      contributorPage + 1 < request.contributors.length
    )
      contributorPage++;
    if (action === "lastContributor" && request)
      contributorPage = Math.max(0, request.contributors.length - 1);
    refresh();
  }
  const actions = {
    "savedUsage.refresh": read,
    "savedUsage.previousRequest": (input: UIActionContext) => navigate("previousRequest", input),
    "savedUsage.nextRequest": (input: UIActionContext) => navigate("nextRequest", input),
    "savedUsage.firstContributor": (input: UIActionContext) => navigate("firstContributor", input),
    "savedUsage.previousContributor": (input: UIActionContext) =>
      navigate("previousContributor", input),
    "savedUsage.nextContributor": (input: UIActionContext) => navigate("nextContributor", input),
    "savedUsage.lastContributor": (input: UIActionContext) => navigate("lastContributor", input),
    "savedUsage.inspect": async (input: UIActionContext) => {
      if (
        !allowed("inspect", input) ||
        !context.connected ||
        pending ||
        !context.profileId ||
        !context.submissionId ||
        !peer.getSessionContributors
      )
        return;
      const selected = context;
      const requestGeneration = generation;
      pending = true;
      contributors = null;
      requestPage = 0;
      contributorPage = 0;
      status = "Reading saved contributor structure…";
      refresh();
      try {
        const result = await peer.getSessionContributors(selected.profileId, selected.submissionId);
        if (disposed || generation !== requestGeneration) return;
        if (
          result.profileId !== selected.profileId ||
          result.submissionId !== selected.submissionId ||
          result.identity.runtimeId !== selected.identity.runtimeId ||
          result.identity.historyId !== selected.identity.historyId ||
          result.identity.sessionId !== selected.identity.sessionId
        ) {
          status = "Contributor identity mismatch; evidence unavailable.";
        } else {
          contributors = result;
          status = `Saved contributors: ${result.status}. Structure only; not content-integrity proof.`;
        }
      } catch {
        if (!disposed && generation === requestGeneration)
          status = "Saved contributors could not be read; evidence unavailable.";
      } finally {
        if (!disposed && generation === requestGeneration) {
          pending = false;
          refresh();
        }
      }
    },
    "savedUsage.previous": (input: UIActionContext) => {
      if (allowed("previous", input) && page > 0) {
        page--;
        refresh();
      }
    },
    "savedUsage.next": (input: UIActionContext) => {
      if (allowed("next", input) && receipt && page + 1 < receipt.calls.length) {
        page++;
        refresh();
      }
    },
    "savedUsage.close": (input: UIActionContext) => {
      if (!allowed("close", input)) return;
      clear();
      context = { ...context, open: false };
      selectedKey = key(context);
      refresh();
      onClose();
    },
  };
  return {
    source,
    isOpen: () => !disposed && context.open,
    /** True after any of the view's own actions rejected; the host shows the failure. */
    actionFailed: () => actionFailed,
    update(next: SavedUsageContext) {
      if (disposed) return;
      context = { ...next, identity: { ...next.identity } };
      if (key(next) !== selectedKey) {
        selectedKey = key(next);
        clear();
        status = "Selection changed; Refresh to inspect saved receipts.";
      }
      refresh();
    },
    /** Re-renders the controls under the host's current binding after its state changed. */
    rebind() {
      const next = hostGeneration();
      if (disposed || next === boundHostGeneration) return;
      boundHostGeneration = next;
      refresh();
    },
    dispose,
  };
}
