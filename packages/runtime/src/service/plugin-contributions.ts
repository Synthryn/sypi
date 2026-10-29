import type { PluginSlotSelection } from "../../../protocol/src/plugin-customization-contract.ts";
import { randomUUID } from "node:crypto";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import type { ContributionSnapshot } from "../../../protocol/src/plugin-contribution-snapshot.ts";
import {
  encodePublicNotification,
  encodePublicResult,
  matchPublicAction,
  type PublicIdentity,
  type PublicParams,
  type PublicView,
  type PublicViewBinding,
} from "../../../protocol/src/public-session-contract.ts";
import type {
  PluginCommandDispatcher,
  PluginPresentationBackend,
  PresentationDelivery,
} from "../plugins/dispatch.ts";

import type { SessionViewStore } from "../storage/session-views.ts";

export function retainContribution(store: SessionViewStore, item: PresentationDelivery): void {
  const { occurrence, delivery } = item;
  if (!occurrence.identity) throw new Error("presentation history requires a session");
  const parts: string[] = [];
  if (delivery.kind === "notification") parts.push(delivery.text);
  else {
    parts.push(delivery.view.fallback.text);
    const visit = (node: PublicView["root"]) => {
      if (node.kind === "text") parts.push(node.text);
      else {
        parts.push(node.label);
        if (node.kind === "group") node.children.forEach(visit);
        else if (node.kind === "input") parts.push(node.value);
        else if (node.kind === "choice") parts.push(...node.options.map((option) => option.label));
      }
    };
    visit(delivery.view.root);
    if (delivery.view.rich) {
      parts.push(delivery.view.rich.columns.join(" | "));
      parts.push(...delivery.view.rich.rows.map((row) => row.join(" | ")));
    }
  }
  const text = [...new Set(parts)].join("\n");
  const version = occurrence.instance.package.version;
  store.saveContribution(occurrence.identity, {
    deliveryId: item.deliveryId,
    profileId: occurrence.instance.profileId,
    pluginOrigin: occurrence.instance.package.origin,
    pluginId: occurrence.instance.package.id,
    packageDigest: occurrence.instance.package.digest,
    packageVersion: `${version.major}.${version.minor}.${version.patch}`,
    generation: occurrence.instance.generation,
    configRevision: occurrence.configRevision ?? occurrence.instance.configRevision,
    operationId: occurrence.operationId,
    runId: occurrence.runId,
    content: text.length <= 4096 ? text : `${text.slice(0, 4096 - 15)}\n[truncated]`,
  });
}
/** Live handles never enter persistence or replay; each replacement fences its predecessor. */
export class AttachmentContributions {
  private readonly attachments = new Map<
    string,
    {
      connectionId: string;
      identity: PublicIdentity;
      profileId: string;
      subscriptionId: string | null;
      send: (frame: Uint8Array) => boolean;
      bindings: PublicViewBinding[];
      deliveries: readonly PresentationDelivery[];
      richKinds: readonly "table"[];
    }
  >();
  private readonly streamId = randomUUID();
  private sequence = 0n;
  private readonly unsubscribe: readonly (() => void)[];
  private readonly dispatcher: PluginCommandDispatcher;
  private readonly presentation: PluginPresentationBackend;
  private readonly mode: ContributionMode;
  private readonly configRevision: (connectionId: string, profileId: string) => string;
  private readonly layout: (
    connectionId: string,
    profileId: string,
  ) => readonly PluginSlotSelection[];
  constructor(
    dispatcher: PluginCommandDispatcher,
    presentation: PluginPresentationBackend,
    mode: ContributionMode,
    configRevision: (connectionId: string, profileId: string) => string,
    layout: (connectionId: string, profileId: string) => readonly PluginSlotSelection[] = () => [],
    retain: (delivery: PresentationDelivery) => void = () => {},
  ) {
    this.dispatcher = dispatcher;
    this.presentation = presentation;
    this.mode = mode;
    this.configRevision = configRevision;
    this.layout = layout;
    const changed = () => this.changed();
    this.unsubscribe = [
      dispatcher.registry.subscribe(changed),
      presentation.subscribe(changed),
      presentation.subscribeDelivery(retain),
    ];
  }
  attach(
    connectionId: string,
    attachmentId: string,
    identity: PublicIdentity,
    profileId: string,
    send: (frame: Uint8Array) => boolean,
  ) {
    const previous = this.attachments.get(attachmentId);
    if (previous && previous.connectionId !== connectionId)
      throw new Error("attachment is not authorized");
    if (
      previous &&
      (previous.profileId !== profileId ||
        previous.identity.runtimeId !== identity.runtimeId ||
        previous.identity.historyId !== identity.historyId ||
        previous.identity.sessionId !== identity.sessionId)
    )
      throw new Error("attachment identity changed; use a new attachment");
    if (!previous)
      this.attachments.set(attachmentId, {
        connectionId,
        identity: structuredClone(identity),
        profileId,
        send,
        subscriptionId: null,
        bindings: [],
        deliveries: [],
        richKinds: [],
      });
  }
  private attachment(connectionId: string, attachmentId: string) {
    const entry = this.attachments.get(attachmentId);
    if (!entry || entry.connectionId !== connectionId)
      throw new Error("attachment is not authorized");
    return entry;
  }
  snapshot(connectionId: string, attachmentId: string, richKinds?: readonly "table"[]) {
    const entry = this.attachment(connectionId, attachmentId);
    if (richKinds) entry.richKinds = [...richKinds];
    const portable = <T extends { readonly rich?: { readonly kind: "table" } }>(value: T): T => {
      if (!value.rich || entry.richKinds.includes(value.rich.kind)) return value;
      const { rich: _rich, ...fallback } = value;
      return fallback as T;
    };
    const records = this.dispatcher
      .discover(entry.profileId)
      .map((record) =>
        record.descriptor.kind === "view"
          ? { ...record, descriptor: portable(record.descriptor) }
          : record,
      );
    const deliveries = this.presentation
      .snapshot()
      .filter(
        (item) =>
          item.occurrence.identity?.runtimeId === entry.identity.runtimeId &&
          item.occurrence.identity.historyId === entry.identity.historyId &&
          item.occurrence.identity.sessionId === entry.identity.sessionId &&
          item.occurrence.instance.profileId === entry.profileId,
      )
      .map((item) =>
        item.delivery.kind === "notification"
          ? item
          : {
              ...item,
              delivery: { ...item.delivery, view: portable(item.delivery.view) },
            },
      );
    const bindings: PublicViewBinding[] = [];
    for (const item of deliveries) {
      if (item.delivery.kind === "notification") continue;
      const view = item.delivery.view;
      const record = this.dispatcher.registry
        .discover()
        .find(({ registrationId }) => registrationId === item.registrationId);
      const interactive =
        record?.descriptor.kind === "view" && record.descriptor.actionHandler !== null;
      const actions: PublicViewBinding["actions"][number][] = [];
      const visit = (node: PublicView["root"]) => {
        if (node.kind === "group") node.children.forEach(visit);
        else if (node.kind !== "text")
          actions.push({
            nodeId: node.nodeId,
            handle: interactive ? { actionId: randomUUID(), actionNonce: randomUUID() } : null,
          });
      };
      visit(view.root);
      bindings.push({ target: view.target, execution: view.execution, scope: view.scope, actions });
    }
    const snapshot: ContributionSnapshot = {
      identity: entry.identity,
      cursor: { streamId: this.streamId, sequence: String(this.sequence) },
      registryRevision: this.dispatcher.registry.revision,
      configRevision: this.configRevision(connectionId, entry.profileId),
      records,
      layout: this.layout(connectionId, entry.profileId),
      deliveries: deliveries.map(({ deliveryId, delivery }) => ({ deliveryId, delivery })),
    };
    const replacement = { snapshot, viewBindings: bindings };
    // Validate the whole replacement before installing even one new handle.
    encodePublicResult("client.contributions.snapshot", "snapshot", replacement, undefined, {
      protocol: { major: 1, minor: 1 },
      features: ["plugin.contributions.v1"],
      contributionMode: this.mode,
    });
    entry.deliveries = deliveries;
    entry.bindings = bindings;
    return replacement;
  }
  subscribe(connectionId: string, attachmentId: string) {
    const entry = this.attachment(connectionId, attachmentId);
    entry.subscriptionId = randomUUID();
    return { subscriptionId: entry.subscriptionId, identity: entry.identity, cursor: "0" };
  }
  unsubscribeConnection(connectionId: string, subscriptionId: string) {
    for (const entry of this.attachments.values()) {
      if (entry.connectionId !== connectionId || entry.subscriptionId !== subscriptionId) continue;
      entry.subscriptionId = null;
      entry.bindings = [];
      return { status: "unsubscribed" as const };
    }
    return { status: "already-unsubscribed" as const };
  }
  async action(connectionId: string, action: PublicParams<"client.view.action">) {
    const entry = this.attachment(connectionId, action.attachmentId);
    const item = entry.deliveries.find(
      ({ delivery }) =>
        delivery.kind !== "notification" &&
        delivery.view.scope.viewId === action.scope.viewId &&
        delivery.view.scope.viewRevision === action.scope.viewRevision,
    );
    const binding = entry.bindings.find(
      ({ scope }) =>
        scope.viewId === action.scope.viewId && scope.viewRevision === action.scope.viewRevision,
    );
    if (
      !item ||
      item.delivery.kind === "notification" ||
      !binding ||
      !this.presentation.snapshot().some((live) => live.deliveryId === item.deliveryId)
    )
      throw new Error("stale-target");
    matchPublicAction(action, action.attachmentId, item.delivery.view, binding);
    // Consume synchronously before the first plugin/transport wait, including failed callbacks.
    entry.bindings = entry.bindings.map((local) =>
      local !== binding
        ? local
        : {
            ...local,
            actions: local.actions.map((node) =>
              node.nodeId === action.nodeId ? { ...node, handle: null } : node,
            ),
          },
    );
    await this.dispatcher.viewAction(item, action);
    return { status: "accepted" as const, viewRevision: action.scope.viewRevision };
  }
  changed() {
    this.sequence++;
    for (const [attachmentId, entry] of this.attachments) {
      if (!entry.subscriptionId) continue;
      try {
        const replacement = this.snapshot(entry.connectionId, attachmentId);
        const frame = encodePublicNotification(
          {
            jsonrpc: "2.0",
            method: "runtime.contributions.changed",
            params: {
              subscriptionId: entry.subscriptionId,
              ...replacement,
            },
          },
          undefined,
          {
            protocol: { major: 1, minor: 1 },
            features: ["plugin.contributions.v1"],
            contributionMode: this.mode,
          },
        );
        if (entry.send(frame)) continue;
      } catch {
        /* A whole replacement failed; no partial handles survive. */
      }
      entry.bindings = [];
      entry.send(
        encodePublicNotification({
          jsonrpc: "2.0",
          method: "runtime.session.repair",
          params: {
            subscriptionId: entry.subscriptionId,
            identity: entry.identity,
            reason: "item-too-large",
          },
        }),
      );
      entry.subscriptionId = null;
    }
  }
  disconnect(connectionId: string) {
    for (const [id, entry] of this.attachments)
      if (entry.connectionId === connectionId) this.attachments.delete(id);
  }
  dispose() {
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.attachments.clear();
  }
}
