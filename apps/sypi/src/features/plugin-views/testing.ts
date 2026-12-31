import type {
  ContributionDelivery,
  ContributionRecord,
} from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginSlotSelection } from "../../../../../packages/protocol/src/plugin-customization-contract.ts";
import {
  nodes,
  type PublicClientNode,
} from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type {
  PublicParams,
  PublicView,
  PublicViewBinding,
} from "../../../../../packages/protocol/src/public-session-methods.ts";
import type { ControlResult } from "../../runtime/control.ts";
import type { UiEvent } from "../../state/events.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { PluginViews, ViewDelivery } from "../../runtime/plugin-views.ts";

type Sent = Omit<PublicParams<"client.view.action">, "attachmentId">;

export interface FakeViews {
  readonly views: PluginViews;
  /** Replace what the packages publish; every subscriber is told. */
  set(next: {
    records?: readonly ContributionRecord[];
    deliveries?: readonly ViewDelivery[];
    layout?: readonly PluginSlotSelection[];
  }): void;
  /** A session opened: its snapshot lands, so what `next` publishes is what it already held. */
  open(next: Parameters<FakeViews["set"]>[0]): void;
  readonly actions: Sent[];
  readonly runs: { packageId: string; name: string; text: string | undefined }[];
}

/** Plugin views held in this process: the test decides what is published and sees what is sent. */
export function fakeViews(): FakeViews {
  let records: readonly ContributionRecord[] = [];
  let deliveries: readonly ViewDelivery[] = [];
  let layout: readonly PluginSlotSelection[] = [];
  let epoch = 0;
  const listeners = new Set<() => void>();
  const actions: Sent[] = [];
  const runs: FakeViews["runs"] = [];
  const ok: Promise<ControlResult> = Promise.resolve({ ok: true });
  const set: FakeViews["set"] = (next) => {
    records = next.records ?? records;
    deliveries = next.deliveries ?? deliveries;
    layout = next.layout ?? layout;
    for (const listener of listeners) listener();
  };
  return {
    actions,
    runs,
    set,
    open(next) {
      epoch++;
      set(next);
    },
    views: {
      epoch: () => epoch,
      records: () => records,
      deliveries: () => deliveries,
      layout: () => layout,
      subscribe(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      action(request) {
        actions.push(request);
        return ok;
      },
      run(packageId, name, text) {
        runs.push({ packageId, name, text });
        return ok;
      },
    },
  };
}

const PACKAGE = (id: string) => ({
  origin: "fixture",
  id,
  digest: "digest",
  version: { major: 1, minor: 0, patch: 0 },
});

const record = (
  packageId: string,
  contributionId: string,
  descriptor: ContributionRecord["descriptor"],
  state: ContributionRecord["state"] = "eligible",
): ContributionRecord => ({
  key: { origin: "fixture", packageId, contributionId, generation: "generation-1" },
  package: PACKAGE(packageId),
  registrationId: `${packageId}-${contributionId}`,
  revision: "1",
  state,
  descriptor,
});

export const commandRecord = (
  packageId: string,
  name: string,
  description = "",
): ContributionRecord =>
  record(packageId, name, {
    kind: "command",
    contributionId: name,
    name,
    description,
    placement: { surface: "command-palette", position: 0 },
    handler: { id: name, inputContract: "json-v1", outputContract: "json-v1" },
  });

export const toolRecord = (
  packageId: string,
  contributionId: string,
  description: string,
): ContributionRecord => {
  const schema = {
    type: "object" as const,
    properties: {},
    required: [],
    additionalProperties: false as const,
  };
  return record(packageId, contributionId, {
    kind: "tool",
    contributionId,
    description,
    handler: { id: contributionId, inputContract: "json-v1", outputContract: "json-v1" },
    inputSchemaRevision: "json-v1",
    outputSchemaRevision: "json-v1",
    inputSchema: schema,
    outputSchema: schema,
    consent: { family: "plugin", capability: "tool.invoke" },
  });
};

/** A package view as the registry holds it, placed on `surface`. */
export const viewRecord = (
  packageId: string,
  viewId: string,
  surface: "session-panel" | "running-work" | "composer-ghost" | "composer-words",
  pressCommand?: string,
): ContributionRecord =>
  record(packageId, `${viewId}-view`, {
    kind: "view",
    contributionId: `${viewId}-view`,
    viewId,
    placement: { surface, position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: viewId },
    root: { kind: "text", nodeId: "t", text: viewId },
    ...(pressCommand === undefined ? {} : { pressCommand }),
  });

export const componentRecord = (
  packageId: string,
  contributionId: string,
  text: string,
  root: PublicClientNode = { kind: "text", nodeId: `${contributionId}-text`, text },
): ContributionRecord =>
  record(packageId, contributionId, {
    kind: "component",
    contributionId,
    placement: { slot: "left", position: 0 },
    requiredInteractions: ["text", "button", "group"],
    fallback: { kind: "text", text },
    root,
  });

export const layoutRecord = (
  packageId: string,
  contributionId: string,
  components: readonly string[],
  slot: "left" | "right" | "top" = "left",
  position = 0,
): ContributionRecord =>
  record(packageId, contributionId, {
    kind: "layout",
    contributionId,
    placement: { slot, position },
    style: { direction: "column", gap: 0 },
    components: [...components],
    fallback: { kind: "text", text: "Unavailable" },
  });

/** A form or choice list as a package publishes it, with a live handle for every control. */
export function delivery(options: {
  readonly deliveryId?: string;
  readonly packageId?: string;
  readonly viewId?: string;
  readonly revision?: string;
  readonly root: PublicClientNode;
  readonly kind?: "panel" | "form" | "choices";
  readonly choiceNodeId?: string;
  /** Controls drawn without a handle (a package cannot make its own live). */
  readonly unbound?: readonly string[];
  readonly rich?: PublicView["rich"];
}): ViewDelivery {
  const view: PublicView = {
    target: {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      operationId: "operation",
    },
    execution: {
      profileId: "profile",
      runId: "run",
      generation: "generation",
      configRevision: "config",
    },
    scope: {
      pluginId: options.packageId ?? "plugin",
      pluginGeneration: "generation",
      viewId: options.viewId ?? "view",
      viewRevision: options.revision ?? "1",
    },
    requiredInteractions: [...new Set(nodes(options.root).map(({ kind }) => kind))],
    fallback: { kind: "text", text: "fallback" },
    ...(options.rich === undefined ? {} : { rich: options.rich }),
    root: options.root,
  };
  const controls: string[] = [];
  const walk = (node: PublicClientNode): void => {
    if (node.kind === "group") node.children.forEach(walk);
    else if (["button", "input", "choice"].includes(node.kind)) controls.push(node.nodeId);
  };
  walk(options.root);
  const binding: PublicViewBinding = {
    target: view.target,
    execution: view.execution,
    scope: view.scope,
    actions: controls.map((nodeId) => ({
      nodeId,
      handle: options.unbound?.includes(nodeId)
        ? null
        : {
            actionId: `action-${nodeId}-${view.scope.viewRevision}`,
            actionNonce: `nonce-${nodeId}`,
          },
    })),
  };
  const shown: ContributionDelivery =
    options.kind === "choices"
      ? { kind: "choices", view, choiceNodeId: options.choiceNodeId ?? "choice" }
      : options.kind === "form"
        ? { kind: "form", view, fieldNodeIds: [], submitNodeId: "save" }
        : { kind: "panel", view };
  return { deliveryId: options.deliveryId ?? "d1", delivery: shown, binding };
}

/** Puts one message in the active session: panels only show once the welcome card is gone. */
export function startConversation(m: {
  readonly client: ClientStore;
  readonly emit: (...events: UiEvent[]) => void;
}): void {
  m.client.switchSession("s1");
  m.emit(
    { sessionId: "s1", seq: 1, type: "message.started", messageId: "u", role: "user" },
    { sessionId: "s1", seq: 2, type: "block.delta", messageId: "u", blockId: "u-b", text: "hi" },
  );
}

/**
 * Empties the fake until the feature is mounted, so what the test published counts as published
 * during this run; the returned function starts the conversation and publishes it.
 */
export function holdBack(fake: FakeViews): (m: Parameters<typeof startConversation>[0]) => void {
  const held = fake.views.deliveries();
  fake.set({ deliveries: [] });
  return (m) => {
    startConversation(m);
    fake.set({ deliveries: held });
  };
}
