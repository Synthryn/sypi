import { planPages, type Page } from "./contribution-pages.ts";
import type { PluginSlotSelection } from "../../../protocol/src/plugin-customization-contract.ts";
import { createHash, randomUUID } from "node:crypto";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import type { ContributionSnapshot } from "../../../protocol/src/plugin-contribution-snapshot.ts";
import {
  encodePublicNotification,
  encodePublicResult,
} from "../../../protocol/src/public-session-contract.ts";
import { matchPublicAction } from "../../../protocol/src/public-session-bindings.ts";
import {
  type PublicIdentity,
  type PublicParams,
  type PublicView,
  type PublicViewBinding,
} from "../../../protocol/src/public-session-methods.ts";
import type { PluginCommandDispatcher } from "../plugins/dispatch.ts";
import type {
  PluginPresentationBackend,
  PresentationDelivery,
} from "../plugins/dispatch-presentation.ts";

import type { SessionViewStore } from "../storage/session-views.ts";

/** `profile/package/view`: the key a saved panel line and a live panel share. */
export const liveKey = (
  profileId: string,
  scope: { readonly pluginId: string; readonly viewId: string },
): string => JSON.stringify([profileId, scope.pluginId, scope.viewId]);

export function retainContribution(store: SessionViewStore, item: PresentationDelivery): void {
  const { occurrence, delivery } = item;
  if (!occurrence.identity) throw new Error("presentation history requires a session");
  const parts: string[] = [];
  if (delivery.kind === "notification") parts.push(delivery.text);
  else {
    parts.push(delivery.view.fallback.text);
    const visit = (node: PublicView["root"]) => {
      switch (node.kind) {
        case "text":
          parts.push(node.text);
          break;
        case "group":
          parts.push(node.label);
          node.children.forEach(visit);
          break;
        case "input":
          parts.push(node.label, node.value);
          break;
        case "choice":
          parts.push(node.label, ...node.options.map((option) => option.label));
          break;
        case "button":
          parts.push(node.label);
          break;
        case "diff":
          parts.push(node.label, node.text);
          break;
        case "code":
          parts.push(node.text);
          break;
        case "table":
          parts.push(node.columns.map((column) => column.label).join(" | "));
          parts.push(...node.rows.map((row) => row.join(" | ")));
          break;
        case "image":
          parts.push(node.alt);
          break;
        case "progress":
          parts.push(node.label);
          break;
        case "badges":
          parts.push(node.items.map((badge) => badge.label).join(" "));
          break;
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
    ...(delivery.kind === "notification"
      ? { kind: "notice" as const }
      : { viewId: delivery.view.scope.viewId }),
  });
}
/** Bytes of a page frame that are not records or deliveries: identity, revisions, envelope. */
const FRAME_OVERHEAD = 4096;

interface Plan {
  /** Every snapshot field besides the cursor and the paged lists; each page copies it whole. */
  readonly head: Pick<ContributionSnapshot, "identity" | "registryRevision" | "configRevision">;
  readonly cursor: ContributionSnapshot["cursor"];
  readonly records: ContributionSnapshot["records"];
  readonly layout: readonly PluginSlotSelection[];
  readonly deliveries: readonly PresentationDelivery[];
  /** The deliveries as the snapshot carries them. */
  readonly projected: ContributionSnapshot["deliveries"];
  /** Parallel to `deliveries`; absent for a notification, which has no controls. */
  readonly bindings: readonly (PublicViewBinding | undefined)[];
  readonly pages: readonly Page[];
  /**
   * The head and the paged lists as the frame serializes them, with handles reduced to present or
   * absent, hashed: two plans with one key send a client the same replacement but for cursor and
   * handles. A subscription keeps the last key it was sent, and the text runs to megabytes.
   */
  readonly key: string;
}

interface Attachment {
  connectionId: string;
  identity: PublicIdentity;
  profileId: string;
  subscriptionId: string | null;
  /** The subscription a repair ended: its client still unsubscribes it, which frees the entry. */
  repaired: string | null;
  send: (frame: Uint8Array) => boolean;
  bindings: PublicViewBinding[];
  deliveries: readonly PresentationDelivery[];
  richKinds: readonly "table"[];
  /** What the last first page read; later pages are cut from it. */
  plan: Plan | undefined;
  /** The key of the last replacement this subscription received whole, if its handles still hold. */
  sent: string | undefined;
}

const json = (value: unknown): string => JSON.stringify(value) ?? "";
/** The bytes a serialized value takes in a frame, with its separator. */
const bytes = (text: string): number => Buffer.byteLength(text) + 1;
/** Keys a binding by which controls are live, not by its one-use handles. */
const handles = (key: string, value: unknown): unknown =>
  key === "handle" ? value !== null : value;

/** Live handles never enter persistence or replay; each replacement fences its predecessor. */
export class AttachmentContributions {
  private readonly context: {
    readonly protocol: { readonly major: 1; readonly minor: 1 };
    readonly features: readonly ["plugin.contributions.v1"];
    readonly contributionMode: ContributionMode;
  };
  private readonly attachments = new Map<string, Attachment>();
  private readonly streamId = randomUUID();
  private sequence = 0n;
  private readonly unsubscribe: readonly (() => void)[];
  private readonly dispatcher: PluginCommandDispatcher;
  private readonly presentation: PluginPresentationBackend;
  private readonly mode: ContributionMode;
  private readonly configRevision: (connectionId: string, profileId: string) => string;
  private readonly folderOf: (connectionId: string) => string | undefined;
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
    folderOf: (connectionId: string) => string | undefined = () => undefined,
  ) {
    this.folderOf = folderOf;
    this.dispatcher = dispatcher;
    this.presentation = presentation;
    this.mode = mode;
    this.configRevision = configRevision;
    this.layout = layout;
    this.context = {
      protocol: { major: 1, minor: 1 },
      features: ["plugin.contributions.v1"],
      contributionMode: mode,
    };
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
        repaired: null,
        bindings: [],
        deliveries: [],
        richKinds: [],
        plan: undefined,
        sent: undefined,
      });
  }
  private attachment(connectionId: string, attachmentId: string) {
    const entry = this.attachments.get(attachmentId);
    if (!entry || entry.connectionId !== connectionId)
      throw new Error("attachment is not authorized");
    return entry;
  }
  /**
   * The views this session is showing live, as `liveKey`s: their saved lines would only repeat
   * them. Deliveries are kept in memory, so a reopened or restarted session has none until its
   * package publishes again, and its saved lines stay readable meanwhile.
   */
  liveViews(identity: PublicIdentity, profileId: string): ReadonlySet<string> {
    return new Set(
      this.presentation
        .snapshot()
        .flatMap(({ occurrence, delivery }) =>
          delivery.kind !== "notification" &&
          occurrence.identity?.runtimeId === identity.runtimeId &&
          occurrence.identity.historyId === identity.historyId &&
          occurrence.identity.sessionId === identity.sessionId &&
          occurrence.instance.profileId === profileId
            ? [liveKey(profileId, delivery.view.scope)]
            : [],
        ),
    );
  }
  /** Reads the registry and this attachment's deliveries once, split into pages that each fit a frame. */
  private plan(connectionId: string, entry: Attachment): Plan {
    const portable = <T extends { readonly rich?: { readonly kind: "table" } }>(value: T): T => {
      if (!value.rich || entry.richKinds.includes(value.rich.kind)) return value;
      const { rich: _rich, ...fallback } = value;
      return fallback as T;
    };
    const folder = this.folderOf(connectionId);
    const records = this.dispatcher
      .discover({
        profileId: entry.profileId,
        ...(folder === undefined ? {} : { workspaceIdentity: folder }),
      })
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
        else if (node.kind === "button" || node.kind === "input" || node.kind === "choice")
          actions.push({
            nodeId: node.nodeId,
            handle: interactive ? { actionId: randomUUID(), actionNonce: randomUUID() } : null,
          });
      };
      visit(view.root);
      bindings.push({ target: view.target, execution: view.execution, scope: view.scope, actions });
    }
    let nextBinding = 0;
    const perDelivery = deliveries.map((item) =>
      item.delivery.kind === "notification" ? undefined : bindings[nextBinding++],
    );
    const layout = this.layout(connectionId, entry.profileId);
    const projected = deliveries.map(({ deliveryId, delivery }) => ({ deliveryId, delivery }));
    const head = {
      identity: entry.identity,
      registryRevision: this.dispatcher.registry.revision,
      configRevision: this.configRevision(connectionId, entry.profileId),
    };
    // Each list is serialized once: its text both sizes the pages and makes up the key.
    const recordTexts = records.map(json);
    const projectedTexts = projected.map(json);
    const layoutText = json(layout);
    return {
      head,
      cursor: { streamId: this.streamId, sequence: String(this.sequence) },
      records,
      layout,
      deliveries,
      projected,
      bindings: perDelivery,
      pages: planPages(
        recordTexts.map(bytes),
        projectedTexts.map((text, index) => bytes(text) + bytes(json(perDelivery[index]))),
        {
          bytes: this.mode.limits.frameBytes - FRAME_OVERHEAD,
          entries: this.mode.limits.collectionEntries,
          firstReserve: bytes(layoutText),
        },
      ),
      key: createHash("sha256")
        .update(
          [
            json(head),
            layoutText,
            String(records.length),
            ...recordTexts,
            ...projectedTexts,
            JSON.stringify(perDelivery, handles),
          ].join("\n"),
        )
        .digest("base64"),
    };
  }
  /** One page of a plan as a complete replacement: the first carries the layout. */
  private page(plan: Plan, index: number) {
    const part = plan.pages[index] ?? { records: [], deliveries: [] };
    const snapshot: ContributionSnapshot = {
      ...plan.head,
      cursor: plan.cursor,
      records: part.records.map(
        (at) => plan.records[at] as ContributionSnapshot["records"][number],
      ),
      ...(index === 0 ? { layout: plan.layout } : {}),
      deliveries: part.deliveries.map(
        (at) => plan.projected[at] as ContributionSnapshot["deliveries"][number],
      ),
    };
    const viewBindings = part.deliveries.flatMap((at) => plan.bindings[at] ?? []);
    return { snapshot, viewBindings };
  }
  /** Installs every handle of `plan`, fencing the ones before it. */
  private install(entry: Attachment, plan: Plan) {
    entry.plan = plan;
    entry.deliveries = plan.deliveries;
    entry.bindings = plan.bindings.flatMap((binding) => binding ?? []);
  }
  /**
   * Page `page` of the registry. Page 0 reads it fresh and installs every handle of the plan, so
   * it fences its predecessor; later pages come from that plan, and a page past the end is empty.
   */
  snapshot(connectionId: string, attachmentId: string, richKinds?: readonly "table"[], page = 0) {
    const entry = this.attachment(connectionId, attachmentId);
    if (richKinds) entry.richKinds = [...richKinds];
    const plan = page === 0 ? this.plan(connectionId, entry) : entry.plan;
    if (!plan) throw new Error("stale-target");
    const replacement = this.page(plan, page);
    // Validate the whole page before installing even one new handle.
    encodePublicResult(
      "client.contributions.snapshot",
      "snapshot",
      replacement,
      undefined,
      this.context,
    );
    if (page === 0) {
      this.install(entry, plan);
      // Fresh handles fence the ones a notification gave; the caller may not be what shows them.
      // A registry of pages is never notified, only told stale, and this read is the answer to
      // that: it needs no second notice until the registry moves again.
      entry.sent = plan.pages.length > 1 ? plan.key : undefined;
    }
    return replacement;
  }
  subscribe(connectionId: string, attachmentId: string) {
    const entry = this.attachment(connectionId, attachmentId);
    entry.subscriptionId = randomUUID();
    entry.repaired = null;
    // Only a subscription is sent to, so a repaired or dropped client starts again from here.
    entry.sent = undefined;
    return { subscriptionId: entry.subscriptionId, identity: entry.identity, cursor: "0" };
  }
  /**
   * Ends a subscription and forgets its attachment: a client attaches anew for each session it
   * shows and every repair, so a kept entry would hold its whole last plan for the connection's
   * life. A later request naming the attachment attaches it again, without the old handles.
   */
  unsubscribeConnection(connectionId: string, subscriptionId: string) {
    for (const [id, entry] of this.attachments) {
      if (entry.connectionId !== connectionId) continue;
      if (entry.subscriptionId !== subscriptionId && entry.repaired !== subscriptionId) continue;
      this.attachments.delete(id);
      return { status: "unsubscribed" as const };
    }
    return { status: "already-unsubscribed" as const };
  }
  /** Whether a subscribed attachment shows a panel this instance published; a notice does not count. */
  holdsInstance(instanceId: string): boolean {
    for (const entry of this.attachments.values())
      if (
        entry.subscriptionId !== null &&
        entry.deliveries.some(
          ({ delivery, occurrence }) =>
            delivery.kind !== "notification" && occurrence.instance.instanceId === instanceId,
        )
      )
        return true;
    return false;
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
    // The client now holds a spent handle, so the next replacement goes out even if unchanged.
    entry.sent = undefined;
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
    for (const entry of this.attachments.values()) {
      if (!entry.subscriptionId) continue;
      try {
        const plan = this.plan(entry.connectionId, entry);
        // The client holds this replacement already; sending it again would only mint handles.
        if (plan.key === entry.sent) continue;
        // A registry of several pages is not a notification: the client is told to read it again,
        // page by page, and stays subscribed. Repairing instead made it attach anew, which itself
        // changes the registry, so a large one was repaired without end.
        if (plan.pages.length > 1) {
          const stale = encodePublicNotification(
            {
              jsonrpc: "2.0",
              method: "runtime.contributions.stale",
              params: { subscriptionId: entry.subscriptionId },
            },
            undefined,
            this.context,
          );
          if (!entry.send(stale)) throw new Error("stale notice not sent");
          entry.sent = plan.key;
          continue;
        }
        // Encoding validates the whole replacement, so no handle is installed for a refused one.
        const frame = encodePublicNotification(
          {
            jsonrpc: "2.0",
            method: "runtime.contributions.changed",
            params: { subscriptionId: entry.subscriptionId, ...this.page(plan, 0) },
          },
          undefined,
          this.context,
        );
        this.install(entry, plan);
        if (entry.send(frame)) {
          entry.sent = plan.key;
          continue;
        }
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
      entry.repaired = entry.subscriptionId;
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
