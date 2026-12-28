import {
  type Schema,
  type Infer,
  literal,
  integer,
  object,
  array,
  union,
  unique,
  id,
  revision,
  content,
  boolean,
  cursor,
  version,
  identity,
  type execution,
  type limits,
  target,
  operation,
  decision,
  approvalDecision,
} from "./public-session-schema.ts";
import {
  contribution,
  type view,
  binding,
  snapshot,
  eventEnvelope,
  repairReason,
  action,
  handshake,
  handshakeResult,
  contributionSnapshot,
  commandFields,
  plainCommand,
} from "./public-session-views.ts";

export const methods = {
  "client.command.invoke": {
    // `interactive` says the person asked for this run; a command the client ran on its own, or the
    // runtime's wake service, leaves it out and can never ask the host for a continuation.
    params: union(plainCommand, object({ ...commandFields, interactive: literal(true) })) as Schema<
      Infer<typeof plainCommand> & { readonly interactive?: true }
    >,
    result: object({ operationId: id, invocationId: id, status: literal("admitted") }),
  },
  "client.contributions.snapshot": {
    // `page` (default 0) selects one bounded part of a registry larger than a frame; page 0 is
    // computed fresh and later pages come from the plan it made. A page past the end is empty.
    params: union(
      object({ attachmentId: id }),
      object({ attachmentId: id, richKinds: unique(array(literal("table"), 1), (kind) => kind) }),
      object({ attachmentId: id, page: integer(0, 4096) }),
      object({
        attachmentId: id,
        richKinds: unique(array(literal("table"), 1), (kind) => kind),
        page: integer(0, 4096),
      }),
    ) as Schema<{
      readonly attachmentId: string;
      readonly richKinds?: readonly "table"[];
      readonly page?: number;
    }>,
    result: object({ snapshot: contributionSnapshot, viewBindings: array(binding) }),
  },
  // "Not served" below: no runtime answers that call yet. A window speaks the private protocol instead.
  // Not served.
  "client.handshake": { params: handshake, result: handshakeResult },
  // Not served.
  "plugin.handshake": { params: handshake, result: handshakeResult },
  "client.session.open": {
    params: union(
      object({ kind: literal("create"), profileId: id, expectedConfigRevision: revision }),
      object({ kind: literal("attach"), identity }),
    ),
    result: object({ identity, attachmentId: id, snapshot, viewBindings: array(binding) }),
  },
  // Not served.
  "client.session.detach": {
    params: object({ attachmentId: id }),
    result: object({ status: union(literal("detached"), literal("already-detached")) }),
  },
  "client.session.submit": {
    params: object({
      attachmentId: id,
      submissionId: id,
      profileId: id,
      expectedConfigRevision: revision,
      message: object({ kind: literal("text"), text: content }),
    }),
    result: object({ operation }),
  },
  // Not served.
  "client.session.cancel": {
    params: object({ attachmentId: id, target }),
    result: object({
      operation,
      cancellation: union(literal("requested"), literal("already-terminal")),
    }),
  },
  "client.approval.decide": {
    params: object({ attachmentId: id, approval: approvalDecision }),
    result: object({
      approvalId: id,
      target,
      status: union(literal("accepted"), literal("already-decided")),
      decision,
    }),
  },
  // Not served.
  "client.session.replay": {
    params: object({ attachmentId: id, identity, afterCursor: cursor, limit: integer(1, 128) }),
    result: union(
      object({
        kind: literal("events"),
        identity,
        events: array(eventEnvelope),
        cursor,
        more: boolean,
      }),
      object({
        kind: literal("repair-required"),
        identity,
        reason: union(repairReason, literal("conflict")),
      }),
    ),
  },
  // Not served.
  "client.session.snapshot": {
    params: object({ attachmentId: id }),
    result: object({ attachmentId: id, snapshot, viewBindings: array(binding) }),
  },
  "client.session.subscribe": {
    params: object({ attachmentId: id, identity, afterCursor: cursor }),
    result: object({ subscriptionId: id, identity, cursor }),
  },
  "client.session.unsubscribe": {
    params: object({ subscriptionId: id }),
    result: object({ status: union(literal("unsubscribed"), literal("already-unsubscribed")) }),
  },
  // Not served.
  "plugin.contribution.describe": {
    params: object({
      expectedRegistryRevision: revision,
      packageVersion: version,
      contributions: unique(array(contribution), (item) => item.viewId),
    }),
    result: object({
      status: union(literal("recorded"), literal("unchanged")),
      registryRevision: revision,
    }),
  },
  "client.view.action": {
    params: action,
    result: union(
      object({ status: literal("accepted"), viewRevision: revision }),
      object({ status: literal("stale"), viewRevision: revision }),
    ),
  },
} as const;
export type PublicMethod = keyof typeof methods;
export type PublicParams<M extends PublicMethod> = Infer<(typeof methods)[M]["params"]>;
export type PublicResult<M extends PublicMethod> = Infer<(typeof methods)[M]["result"]>;
export type PublicRequest = {
  [M in PublicMethod]: {
    readonly jsonrpc: "2.0";
    readonly id: string;
    readonly method: M;
    readonly params: PublicParams<M>;
  };
}[PublicMethod];
export type PublicIdentity = Infer<typeof identity>;
export type PublicExecution = Infer<typeof execution>;
export type PublicLimits = Infer<typeof limits>;
export type PublicSnapshot = Infer<typeof snapshot>;
export type PublicEventEnvelope = Infer<typeof eventEnvelope>;
export type PublicView = Infer<typeof view>;
export type PublicViewBinding = Infer<typeof binding>;
