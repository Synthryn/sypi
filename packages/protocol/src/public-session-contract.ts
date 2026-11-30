import { encodeRpcNotification, encodeRpcRequest, encodeRpcResponse } from "./rpc-envelope.ts";
import { toUSVString, types as runtimeTypes } from "node:util";
import { parseControlFrame, type ControlObject, type ControlValue } from "./session-contract.ts";
import {
  captureContributionSnapshotBase,
  type ContributionSnapshot,
} from "./plugin-contribution-snapshot.ts";
import { fitsContributionEnvelope, type ContributionMode } from "./plugin-contribution-contract.ts";
import { isPluginHostJson, type PluginHostJson } from "./plugin-host-contract.ts";

// These codecs establish shape and inert compatibility, never a principal or permission.
type Schema<T> = (value: ControlValue | undefined) => T;
type Infer<S> = S extends Schema<infer T> ? T : never;
function invalid(): never {
  throw new SyntaxError("invalid public session contract");
}
function literal<const T extends string | number | boolean | null>(expected: T): Schema<T> {
  return (value) => (value === expected ? expected : invalid());
}
function integer(min: number, max = Number.MAX_SAFE_INTEGER): Schema<number> {
  return (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
      ? value
      : invalid();
}
function text(max: number, min = 0): Schema<string> {
  return (value) =>
    typeof value === "string" &&
    value === toUSVString(value) &&
    Buffer.byteLength(value, "utf8") >= min &&
    Buffer.byteLength(value, "utf8") <= max
      ? value
      : invalid();
}
function object<const S extends Record<string, Schema<unknown>>>(
  fields: S,
): Schema<{ readonly [K in keyof S]: Infer<S[K]> }> {
  return (value) => {
    if (
      value === null ||
      typeof value !== "object" ||
      runtimeTypes.isProxy(value) ||
      Array.isArray(value)
    )
      return invalid();
    const input = value as ControlObject;
    const keys = Object.keys(fields);
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== null && prototype !== Object.prototype) return invalid();
    if (
      Reflect.ownKeys(input).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(input, key))
    )
      return invalid();
    const result: Record<string, unknown> = {};
    for (const key of keys) {
      const schema = fields[key];
      if (!schema) return invalid();
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value"))
        return invalid();
      Object.defineProperty(result, key, { value: schema(descriptor.value), enumerable: true });
    }
    return result as { readonly [K in keyof S]: Infer<S[K]> };
  };
}
function array<T>(schema: Schema<T>, max = 128): Schema<readonly T[]> {
  return (value) => {
    if (
      value === null ||
      typeof value !== "object" ||
      runtimeTypes.isProxy(value) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > max ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      return invalid();
    const result: T[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !Object.hasOwn(descriptor, "value")) return invalid();
      result.push(schema(descriptor.value));
    }
    return result;
  };
}
function union<const S extends readonly Schema<unknown>[]>(
  ...schemas: S
): Schema<Infer<S[number]>> {
  return (value) => {
    for (const schema of schemas) {
      try {
        return schema(value) as Infer<S[number]>;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    return invalid();
  };
}
function unique<T>(schema: Schema<readonly T[]>, key: (value: T) => string): Schema<readonly T[]> {
  return (value) => {
    const result = schema(value);
    return new Set(result.map(key)).size === result.length ? result : invalid();
  };
}
const id = text(256, 1);
const revision = id;
const content = text(65_536);
const icon = (value: ControlValue | undefined): string =>
  typeof value === "string" && /^[a-z][a-z0-9.-]{0,31}$/u.test(value) ? value : invalid();
const label = text(1024);
const boolean = union(literal(true), literal(false));
const cursor: Schema<string> = (value) => {
  const result = text(128, 1)(value);
  return /^(0|[1-9][0-9]*)$/u.test(result) ? result : invalid();
};
const protocol = object({ major: integer(0), minor: integer(0) });
const version = object({ major: integer(0), minor: integer(0), patch: integer(0) });
const identity = object({ runtimeId: id, historyId: id, sessionId: id });
const execution = object({ profileId: id, runId: id, generation: id, configRevision: revision });
const limits = object({
  frameBytes: integer(1024, 1_048_576),
  nesting: integer(4, 64),
  identifierBytes: integer(1, 256),
  collectionEntries: integer(1, 128),
});
const interaction = union(
  literal("text"),
  literal("group"),
  literal("choice"),
  literal("input"),
  literal("button"),
  literal("diff"),
  literal("table"),
  literal("code"),
  literal("image"),
  literal("progress"),
  literal("badges"),
);
/** Every node kind a panel may draw; the cap on a view's required kinds is this many. */
export const PUBLIC_INTERACTION_KINDS = 11;
const interactions = unique(array(interaction, PUBLIC_INTERACTION_KINDS), (value) => value);
const identifiers = unique(array(id), (value) => value);
const target = object({ identity, operationId: id });
const operationShape = object({
  operationId: id,
  submissionId: id,
  profileId: id,
  configRevision: revision,
  status: union(
    literal("queued"),
    literal("running"),
    literal("completed"),
    literal("failed"),
    literal("cancelled"),
  ),
  execution: union(execution, literal(null)),
  effects: union(literal("none"), literal("known"), literal("unknown")),
});
const operation: typeof operationShape = (value) => {
  const result = operationShape(value);
  if (result.status === "queued" && (result.execution !== null || result.effects !== "none"))
    return invalid();
  if (
    (result.status === "running" || result.status === "completed" || result.status === "failed") &&
    result.execution === null
  )
    return invalid();
  if (result.execution === null && result.effects !== "none") return invalid();
  if (
    result.execution &&
    (result.execution.profileId !== result.profileId ||
      result.execution.configRevision !== result.configRevision)
  )
    return invalid();
  return result;
};
const approvalAction = object({
  kind: literal("file-replace"),
  workspaceId: id,
  relativePath: content,
  expectedContentRevision: revision,
  replacementText: content,
});
const approval = object({
  approvalId: id,
  target,
  execution,
  nonce: id,
  actionRevision: revision,
  action: approvalAction,
});
const decision = union(literal("approve"), literal("deny"));
const approvalDecision = object({
  approvalId: id,
  target,
  execution,
  nonce: id,
  actionRevision: revision,
  decision,
});
const scope = object({ pluginId: id, pluginGeneration: id, viewId: id, viewRevision: revision });
type TextNode = { readonly kind: "text"; readonly nodeId: string; readonly text: string };
type GroupNode = {
  readonly kind: "group";
  readonly nodeId: string;
  readonly label: string;
  readonly children: readonly PublicNode[];
};
type ChoiceNode = {
  readonly kind: "choice";
  readonly nodeId: string;
  readonly label: string;
  readonly options: readonly {
    readonly id: string;
    readonly label: string;
    /** An icon id from the client's icon pack; a client that lacks it draws the words alone. */
    readonly icon?: string;
  }[];
  readonly selectedId: string | null;
};
type InputNode = {
  readonly kind: "input";
  readonly nodeId: string;
  readonly label: string;
  readonly value: string;
  readonly maxBytes: number;
  /** A text area: Enter inserts a new line, `rows` lines show and the rest scrolls. */
  readonly multiline?: true;
  /** Single line only: the client sends the text a moment after each edit instead of waiting for Enter (search as you type). */
  readonly live?: true;
  readonly rows?: number;
};
type ButtonNode = {
  readonly kind: "button";
  readonly nodeId: string;
  readonly label: string;
  /** An icon id from the client's icon pack, drawn before the label. */
  readonly icon?: string;
  /**
   * Set on every button of a run that picks one of several (tabs, a root, a workspace): the client
   * draws the run as one segmented control and marks the `true` one.
   */
  readonly selected?: boolean;
};
type DiffNode = {
  readonly kind: "diff";
  readonly nodeId: string;
  /** The file the change is to, shown as the header. */
  readonly label: string;
  readonly text: string;
};
type TableNode = {
  readonly kind: "table";
  readonly nodeId: string;
  readonly columns: readonly {
    readonly label: string;
    readonly align: "left" | "right" | "center";
  }[];
  readonly rows: readonly (readonly string[])[];
};
type CodeNode = {
  readonly kind: "code";
  readonly nodeId: string;
  readonly language: string;
  readonly text: string;
};
type ImageNode = {
  readonly kind: "image";
  readonly nodeId: string;
  /** A file in the workspace or the package's own data folder; the client reads it. */
  readonly path: string;
  readonly alt: string;
};
type ProgressNode = {
  readonly kind: "progress";
  readonly nodeId: string;
  readonly label: string;
  readonly value: number;
  readonly max: number;
};
type BadgesNode = {
  readonly kind: "badges";
  readonly nodeId: string;
  readonly items: readonly {
    readonly label: string;
    readonly tone: "neutral" | "info" | "success" | "warning" | "danger";
  }[];
};
export type PublicNode =
  | TextNode
  | GroupNode
  | ChoiceNode
  | InputNode
  | ButtonNode
  | DiffNode
  | TableNode
  | CodeNode
  | ImageNode
  | ProgressNode
  | BadgesNode;
export type PublicClientNode = PublicNode;
export type PublicClientInteraction = Infer<typeof interaction>;
/** A picture path is a plain file path: no control characters and no `..` step. */
function isPanelImagePath(path: string): boolean {
  // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
  return !/[\u0000-\u001f]/u.test(path) && !path.split(/[\\/]/u).includes("..");
}
const node: Schema<PublicNode> = (value) => {
  const ids = new Set<string>();
  const read = (input: ControlValue | undefined, depth: number): PublicNode => {
    if (depth > 16 || ids.size >= 128) return invalid();
    // Decode the discriminator without invoking accessors on supplied in-memory data.
    if (!input || typeof input !== "object" || runtimeTypes.isProxy(input)) return invalid();
    const kind = Object.getOwnPropertyDescriptor(input, "kind");
    if (!kind || !Object.hasOwn(kind, "value")) return invalid();
    let result: PublicNode;
    switch (kind.value) {
      case "text":
        result = object({ kind: literal("text"), nodeId: id, text: content })(input);
        break;
      case "group": {
        // Reserve this ID before descending so cycles and duplicate ancestors fail boundedly.
        const descriptor = Object.getOwnPropertyDescriptor(input, "nodeId");
        if (!descriptor || !Object.hasOwn(descriptor, "value")) return invalid();
        const nodeId = id(descriptor.value);
        if (ids.has(nodeId)) return invalid();
        ids.add(nodeId);
        return object({
          kind: literal("group"),
          nodeId: id,
          label,
          children: array((child) => read(child, depth + 1), 32),
        })(input);
      }
      case "choice":
        result = object({
          kind: literal("choice"),
          nodeId: id,
          label,
          options: unique(
            array(union(object({ id, label }), object({ id, label, icon })), 32),
            (option) => option.id,
          ),
          selectedId: union(id, literal(null)),
        })(input);
        break;
      case "input": {
        const base = { kind: literal("input"), nodeId: id, label, value: content };
        result = union(
          object({ ...base, maxBytes: integer(1, 65_536) }),
          object({ ...base, maxBytes: integer(1, 65_536), live: literal(true) }),
          object({
            ...base,
            maxBytes: integer(1, 65_536),
            multiline: literal(true),
            rows: integer(2, 16),
          }),
        )(input) as InputNode;
        break;
      }
      case "button":
        result = union(
          object({ kind: literal("button"), nodeId: id, label }),
          object({ kind: literal("button"), nodeId: id, label, icon }),
          object({ kind: literal("button"), nodeId: id, label, selected: boolean }),
          object({ kind: literal("button"), nodeId: id, label, icon, selected: boolean }),
        )(input);
        break;
      case "diff":
        result = object({ kind: literal("diff"), nodeId: id, label, text: content })(input);
        break;
      case "table":
        result = object({
          kind: literal("table"),
          nodeId: id,
          columns: array(
            object({
              label: text(128, 1),
              align: union(literal("left"), literal("right"), literal("center")),
            }),
            8,
          ),
          rows: array(array(text(1024), 8), 64),
        })(input);
        break;
      case "code":
        result = object({
          kind: literal("code"),
          nodeId: id,
          language: text(64),
          text: content,
        })(input);
        break;
      case "image":
        result = object({ kind: literal("image"), nodeId: id, path: text(1024, 1), alt: label })(
          input,
        );
        break;
      case "progress":
        result = object({
          kind: literal("progress"),
          nodeId: id,
          label,
          value: integer(0, 1_000_000),
          max: integer(1, 1_000_000),
        })(input);
        break;
      case "badges":
        result = object({
          kind: literal("badges"),
          nodeId: id,
          items: array(
            object({
              label: text(128, 1),
              tone: union(
                literal("neutral"),
                literal("info"),
                literal("success"),
                literal("warning"),
                literal("danger"),
              ),
            }),
            32,
          ),
        })(input);
        break;
      default:
        return invalid();
    }
    if (ids.has(result.nodeId)) return invalid();
    ids.add(result.nodeId);
    if (
      result.kind === "choice" &&
      result.selectedId !== null &&
      !result.options.some((option) => option.id === result.selectedId)
    )
      return invalid();
    if (result.kind === "input" && Buffer.byteLength(result.value, "utf8") > result.maxBytes)
      return invalid();
    if (result.kind === "table") {
      const width = result.columns.length;
      // A table is at most 16 KiB, like the supervised rich table.
      if (
        width === 0 ||
        result.rows.some((row) => row.length !== width) ||
        Buffer.byteLength(JSON.stringify(result), "utf8") > 16_384
      )
        return invalid();
    }
    if (result.kind === "progress" && result.value > result.max) return invalid();
    if (result.kind === "image" && !isPanelImagePath(result.path)) return invalid();
    return result;
  };
  return read(value, 1);
};
function nodes(root: PublicNode): readonly PublicNode[] {
  const result: PublicNode[] = [];
  const visit = (current: PublicNode) => {
    result.push(current);
    if (current.kind === "group") for (const child of current.children) visit(child);
  };
  visit(root);
  return result;
}
export function isPublicClientInteraction(value: unknown): value is PublicClientInteraction {
  return (
    value === "text" ||
    value === "group" ||
    value === "choice" ||
    value === "input" ||
    value === "button" ||
    value === "diff" ||
    value === "table" ||
    value === "code" ||
    value === "image" ||
    value === "progress" ||
    value === "badges"
  );
}
export function getPublicClientNodeInteractions(
  value: unknown,
): readonly PublicClientInteraction[] | null {
  try {
    const root = node(value as ControlValue);
    return [...new Set(nodes(root).map((item) => item.kind))];
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
export function isPublicClientNode(value: unknown): value is PublicClientNode {
  return getPublicClientNodeInteractions(value) !== null;
}

const richTableShape = object({
  kind: literal("table"),
  columns: array(text(128, 1), 8),
  rows: array(array(text(1024), 8), 64),
});
const richTable: typeof richTableShape = (value) => {
  const result = richTableShape(value);
  if (
    result.columns.length === 0 ||
    result.rows.some((row) => row.length !== result.columns.length) ||
    Buffer.byteLength(JSON.stringify(result), "utf8") > 16_384
  )
    return invalid();
  return result;
};
export type PublicRichView = Infer<typeof richTable>;
export function isPublicRichView(value: unknown): value is PublicRichView {
  try {
    richTable(value as ControlValue);
    return true;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}
const fallback = object({ kind: literal("text"), text: content });
const contributionFields = {
  kind: literal("declarative-view"),
  viewId: id,
  requiredInteractions: interactions,
  fallback,
  root: node,
};
const portableContributionShape = object(contributionFields);
const contributionShape = union(
  portableContributionShape,
  object({ ...contributionFields, rich: richTable }),
) as Schema<Infer<typeof portableContributionShape> & { readonly rich?: PublicRichView }>;
function coverage(root: PublicNode, required: readonly string[]): void {
  if (nodes(root).some((item) => !required.includes(item.kind))) return invalid();
}
const contribution: typeof contributionShape = (value) => {
  const result = contributionShape(value);
  coverage(result.root, result.requiredInteractions);
  return result;
};
const viewFields = {
  target,
  scope,
  execution,
  requiredInteractions: interactions,
  fallback,
  root: node,
};
const portableViewShape = object(viewFields);
const viewShape = union(portableViewShape, object({ ...viewFields, rich: richTable })) as Schema<
  Infer<typeof portableViewShape> & { readonly rich?: PublicRichView }
>;
const view: typeof viewShape = (value) => {
  const result = viewShape(value);
  coverage(result.root, result.requiredInteractions);
  return result;
};
const actionHandle = object({ actionId: id, actionNonce: id });
const binding = object({
  target,
  execution,
  scope,
  actions: unique(
    array(object({ nodeId: id, handle: union(actionHandle, literal(null)) })),
    (action) => action.nodeId,
  ),
});
const registration = object({
  pluginId: id,
  pluginGeneration: id,
  packageVersion: version,
  status: union(literal("active"), literal("draining"), literal("disabled")),
  contributions: unique(array(contribution), (item) => item.viewId),
});
const registry = array(registration);
const snapshotShape = object({
  identity,
  cursor,
  registryRevision: revision,
  operations: array(operation),
  waitingApprovals: array(approval),
  views: array(view),
  registry,
  runtime: union(literal("active"), literal("quiescent"), literal("unknown")),
});
const snapshot: typeof snapshotShape = (value) => {
  const result = snapshotShape(value);
  for (const item of [...result.views, ...result.waitingApprovals]) {
    if (!same(item.target.identity, result.identity)) return refuse("stale-identity");
  }
  return result;
};
const event = union(
  object({ kind: literal("operation.changed"), operation }),
  object({ kind: literal("approval.waiting"), approval }),
  object({
    kind: literal("approval.resolved"),
    approvalId: id,
    target,
    decision: union(decision, literal("revoked")),
  }),
  object({ kind: literal("registry.changed"), registryRevision: revision, registry }),
  object({ kind: literal("view.changed"), view }),
  object({ kind: literal("view.detached"), scope }),
  object({
    kind: literal("runtime.quiescence"),
    state: union(literal("active"), literal("quiescent")),
  }),
);
const selectedProtocol = object({ major: literal(1), minor: union(literal(0), literal(1)) });
const eventEnvelopeShape = object({
  kind: literal("event"),
  version: selectedProtocol,
  identity,
  cursor,
  event,
});
const eventEnvelope: typeof eventEnvelopeShape = (value) => {
  const result = eventEnvelopeShape(value);
  const change = result.event;
  const nestedTarget =
    change.kind === "view.changed"
      ? change.view.target
      : change.kind === "approval.waiting"
        ? change.approval.target
        : change.kind === "approval.resolved"
          ? change.target
          : null;
  if (nestedTarget && !same(nestedTarget.identity, result.identity))
    return refuse("stale-identity");
  return result;
};
const repairReason = union(
  literal("gap"),
  literal("stale-cursor"),
  literal("history-changed"),
  literal("item-too-large"),
);
const actionValue = union(
  object({ kind: literal("press") }),
  object({ kind: literal("choice"), optionId: id }),
  object({ kind: literal("input"), text: content }),
);
export type PublicActionValue = Infer<typeof actionValue>;
const action = object({
  attachmentId: id,
  target,
  execution,
  scope,
  nodeId: id,
  actionId: id,
  actionNonce: id,
  value: actionValue,
});
const handshakeShape = object({
  protocols: unique(array(protocol, 16), (item) => `${item.major}.${item.minor}`),
  applicationVersion: version,
  peer: object({ kind: union(literal("client"), literal("plugin")), declaredId: id }),
  requiredFeatures: identifiers,
  optionalFeatures: identifiers,
  requiredInteractions: interactions,
  optionalInteractions: interactions,
  limits,
});
const handshake: typeof handshakeShape = (value) => {
  const peer = handshakeShape(value);
  if (
    peer.requiredFeatures.some((item) => peer.optionalFeatures.includes(item)) ||
    peer.requiredInteractions.some((item) => peer.optionalInteractions.includes(item))
  )
    return invalid();
  return peer;
};
const handshakeResult = object({
  protocol: selectedProtocol,
  connectionId: id,
  peerId: id,
  runtimeId: id,
  features: identifiers,
  interactions,
  limits,
  registryRevision: revision,
});
const commandArguments: Schema<PluginHostJson> = (value) => {
  return isPluginHostJson(value) ? value : invalid();
};
// The enclosing codec applies the selected contribution mode and complete frame bounds.
const contributionSnapshot: Schema<ContributionSnapshot> = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as unknown as ContributionSnapshot)
    : invalid();
const commandFields = {
  attachmentId: id,
  command: object({ registrationId: id, expectedRevision: revision }),
  submissionId: id,
  profileId: id,
  expectedConfigRevision: revision,
  arguments: commandArguments,
};
const plainCommand = object(commandFields);
const methods = {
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
  "client.handshake": { params: handshake, result: handshakeResult },
  "plugin.handshake": { params: handshake, result: handshakeResult },
  "client.session.open": {
    params: union(
      object({ kind: literal("create"), profileId: id, expectedConfigRevision: revision }),
      object({ kind: literal("attach"), identity }),
    ),
    result: object({ identity, attachmentId: id, snapshot, viewBindings: array(binding) }),
  },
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
export interface PublicDecodeContext {
  readonly protocol: { readonly major: number; readonly minor: number };
  readonly features: readonly string[];
  readonly contributionMode?: ContributionMode;
}
function requireEventVersion(envelope: PublicEventEnvelope, context?: PublicDecodeContext): void {
  const selected = context?.protocol;
  if (
    envelope.version.major !== (selected?.major ?? 1) ||
    envelope.version.minor !== (selected?.minor ?? 0)
  )
    return refuse("unsupported-version");
}
function requireRoute(method: string, context?: PublicDecodeContext): void {
  const feature =
    method === "client.command.invoke"
      ? "plugin.commands.v1"
      : method === "client.contributions.snapshot" || method === "runtime.contributions.changed"
        ? "plugin.contributions.v1"
        : undefined;
  if (
    feature &&
    (context?.protocol.major !== 1 ||
      context.protocol.minor !== 1 ||
      !context.features.includes(feature))
  )
    return refuse("unsupported-required-feature");
}
function validateContributionReplacement(
  value: {
    readonly snapshot: ContributionSnapshot;
    readonly viewBindings: readonly PublicViewBinding[];
  },
  context?: PublicDecodeContext,
): void {
  const mode = context?.contributionMode;
  if (
    !mode ||
    mode.protocol.major !== 1 ||
    mode.protocol.minor !== 1 ||
    !mode.features.includes("contribution.registry.v1") ||
    !captureContributionSnapshotBase(value.snapshot, mode)
  )
    return invalid();
  const views = value.snapshot.deliveries.flatMap(({ delivery }) =>
    "view" in delivery ? [delivery.view] : [],
  );
  if (views.length !== value.viewBindings.length) return invalid();
  const seen = new Set<string>();
  for (const local of value.viewBindings) {
    const current = views.find(
      (item) =>
        same(item.scope, local.scope) &&
        same(item.target, local.target) &&
        same(item.execution, local.execution),
    );
    const key = JSON.stringify([local.scope, local.target, local.execution]);
    if (seen.has(key)) return invalid();
    seen.add(key);
    if (!current) return refuse("stale-target");
    const interactive = nodes(current.root).filter((item) =>
      ["button", "choice", "input"].includes(item.kind),
    );
    if (
      local.actions.length !== interactive.length ||
      interactive.some((item) => !local.actions.some((entry) => entry.nodeId === item.nodeId))
    )
      return invalid();
  }
}
export const PUBLIC_BOOTSTRAP_LIMITS: PublicLimits = {
  frameBytes: 65_536,
  nesting: 16,
  identifierBytes: 256,
  collectionEntries: 128,
};
const errorKinds = [
  "unsupported-version",
  "unsupported-required-feature",
  "unsupported-required-interaction",
  "not-authenticated",
  "not-authorized",
  "stale-identity",
  "revision-conflict",
  "submission-conflict",
  "stale-target",
  "nonce-mismatch",
  "already-decided",
  "unsupported-contribution",
  "limit-exceeded",
  "item-too-large",
  "snapshot-unavailable",
  "repair-required",
  "unavailable",
] as const;
export type PublicErrorKind = (typeof errorKinds)[number];
export class PublicContractError extends Error {
  readonly kind: PublicErrorKind;
  constructor(kind: PublicErrorKind) {
    super(kind);
    this.kind = kind;
  }
}
export class PublicWireError extends SyntaxError {
  readonly code: -32700 | -32600 | -32601 | -32602;
  readonly id: string | null;
  constructor(code: PublicWireError["code"], requestId: string | null) {
    super("invalid public wire request");
    this.code = code;
    this.id = requestId;
  }
}
function refuse(kind: PublicErrorKind): never {
  throw new PublicContractError(kind);
}
function same(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        same((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}
function methodName(value: ControlValue | undefined): PublicMethod {
  if (typeof value !== "string" || !Object.hasOwn(methods, value)) return invalid();
  return value as PublicMethod;
}
function bounded(frame: Uint8Array, selected: PublicLimits): ControlValue {
  limits(selected);
  if (frame.byteLength > selected.frameBytes) return refuse("limit-exceeded");
  const value = parseControlFrame(frame).value;
  // Only these schema fields carry Id/Rev/Feature values; enum and text fields do not.
  const identifierFields = new Set([
    "id",
    "runtimeId",
    "historyId",
    "sessionId",
    "profileId",
    "runId",
    "generation",
    "configRevision",
    "operationId",
    "submissionId",
    "workspaceId",
    "expectedContentRevision",
    "approvalId",
    "nonce",
    "actionRevision",
    "pluginId",
    "pluginGeneration",
    "viewId",
    "viewRevision",
    "nodeId",
    "selectedId",
    "actionId",
    "actionNonce",
    "registryRevision",
    "connectionId",
    "peerId",
    "attachmentId",
    "expectedConfigRevision",
    "subscriptionId",
    "expectedRegistryRevision",
    "registrationId",
    "expectedRevision",
    "optionId",
    "declaredId",
    "features",
    "requiredFeatures",
    "optionalFeatures",
  ]);
  const visit = (item: ControlValue, depth: number, field = "") => {
    if (
      typeof item === "string" &&
      identifierFields.has(field) &&
      Buffer.byteLength(item, "utf8") > selected.identifierBytes
    )
      return refuse("limit-exceeded");
    if (item === null || typeof item !== "object") return;
    if (depth >= selected.nesting) return refuse("limit-exceeded");
    if (Array.isArray(item)) {
      if (item.length > selected.collectionEntries) return refuse("limit-exceeded");
      for (const child of item) visit(child, depth + 1, field);
    } else
      for (const [key, child] of Object.entries(item)) {
        if (child === undefined) return invalid();
        visit(child, depth + 1, key);
      }
  };
  visit(value, 0);
  return value;
}
function asWire(value: unknown): ControlObject {
  // This cast carries no validation; every codec immediately applies its closed schema.
  return value as ControlObject;
}
/** Incoming notifications are diagnostic-only, including unsupported methods or bad params. */
export function parsePublicInbound(
  frame: Uint8Array,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): PublicRequest | null {
  let value: ControlValue;
  try {
    value = bounded(frame, selected);
  } catch (error) {
    if (error instanceof SyntaxError) throw new PublicWireError(-32700, null);
    throw error;
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const fields = value as ControlObject;
    if (
      fields["jsonrpc"] === "2.0" &&
      typeof fields["method"] === "string" &&
      !Object.hasOwn(fields, "id")
    )
      return null;
  }
  return parsePublicRequest(frame, selected, context);
}
export function parsePublicRequest(
  frame: Uint8Array,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): PublicRequest {
  let value: ControlValue;
  try {
    value = bounded(frame, selected);
  } catch (error) {
    if (error instanceof SyntaxError) throw new PublicWireError(-32700, null);
    throw error;
  }
  let envelope;
  try {
    envelope = object({
      jsonrpc: literal("2.0"),
      id,
      method: text(256, 1),
      params: (input: ControlValue | undefined) => (input === undefined ? invalid() : input),
    })(value);
  } catch (error) {
    if (error instanceof SyntaxError) throw new PublicWireError(-32600, null);
    throw error;
  }
  if (!Object.hasOwn(methods, envelope.method)) throw new PublicWireError(-32601, envelope.id);
  const method = methodName(envelope.method);
  requireRoute(method, context);
  try {
    const params = methods[method].params(envelope.params);
    if (
      method === "client.command.invoke" &&
      !isPluginHostJson((params as PublicParams<"client.command.invoke">).arguments, selected)
    )
      return invalid();
    if (
      method.endsWith("handshake") &&
      (params as PublicParams<"client.handshake">).peer.kind !==
        (method === "client.handshake" ? "client" : "plugin")
    )
      return invalid();
    return { ...envelope, method, params } as PublicRequest;
  } catch (error) {
    if (error instanceof SyntaxError) throw new PublicWireError(-32602, envelope.id);
    throw error;
  }
}
export function encodePublicRequest<M extends PublicMethod>(
  method: M,
  requestId: string,
  params: PublicParams<M>,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): Uint8Array {
  const frame = encodeRpcRequest(
    method,
    id(requestId),
    asWire(methods[method].params(asWire(params))),
  );
  parsePublicRequest(frame, selected, context);
  return frame;
}
export function parsePublicResult<M extends PublicMethod>(
  method: M,
  frame: Uint8Array,
  expectedId: string,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): PublicResult<M> {
  const envelope = object({
    jsonrpc: literal("2.0"),
    id,
    result: (input: ControlValue | undefined) => input ?? invalid(),
  })(bounded(frame, selected));
  if (envelope.id !== id(expectedId)) return invalid();
  requireRoute(method, context);
  const result = methods[method].result(envelope.result) as PublicResult<M>;
  if (method === "client.contributions.snapshot") {
    const replacement = result as PublicResult<"client.contributions.snapshot">;
    if (
      !context?.contributionMode ||
      frame.length > context.contributionMode.limits.frameBytes ||
      !fitsContributionEnvelope(envelope, context.contributionMode)
    )
      return invalid();
    validateContributionReplacement(replacement, context);
  }
  if (method === "client.session.replay") {
    const replay = result as PublicResult<"client.session.replay">;
    if (replay.kind === "events")
      for (const replayEvent of replay.events) requireEventVersion(replayEvent, context);
    if (
      replay.kind === "events" &&
      replay.events.some((item) => !same(item.identity, replay.identity))
    )
      return refuse("stale-identity");
  }
  if (method === "client.handshake" || method === "plugin.handshake") {
    const negotiated = result as PublicResult<"client.handshake">;
    if (
      negotiated.features.some(
        (feature) =>
          !supportedFeatures.includes(feature) ||
          (negotiated.protocol.minor === 0 && feature.startsWith("plugin.")),
      )
    )
      return refuse("unsupported-required-feature");
  }
  if (method === "client.session.open" || method === "client.session.snapshot") {
    const installed = result as PublicResult<"client.session.snapshot">;
    validatePublicBindings(installed.snapshot, installed.viewBindings);
    if (
      method === "client.session.open" &&
      !same((result as PublicResult<"client.session.open">).identity, installed.snapshot.identity)
    )
      return refuse("stale-identity");
  }
  return result;
}
export function encodePublicResult<M extends PublicMethod>(
  method: M,
  requestId: string,
  result: PublicResult<M>,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): Uint8Array {
  const frame = encodeRpcResponse(id(requestId), {
    result: asWire(methods[method].result(asWire(result))),
  });
  parsePublicResult(method, frame, requestId, selected, context);
  return frame;
}
const notification = union(
  object({
    jsonrpc: literal("2.0"),
    method: literal("runtime.contributions.changed"),
    params: object({
      subscriptionId: id,
      snapshot: contributionSnapshot,
      viewBindings: array(binding),
    }),
  }),
  object({
    jsonrpc: literal("2.0"),
    method: literal("runtime.session.event"),
    params: object({ subscriptionId: id, frame: eventEnvelope }),
  }),
  object({
    jsonrpc: literal("2.0"),
    method: literal("runtime.session.repair"),
    params: object({
      subscriptionId: id,
      identity,
      reason: union(repairReason, literal("overflow")),
    }),
  }),
);
export type PublicNotification = Infer<typeof notification>;
export function parsePublicNotification(
  frame: Uint8Array,
  selected?: PublicLimits,
): Exclude<PublicNotification, { readonly method: "runtime.contributions.changed" }>;
export function parsePublicNotification(
  frame: Uint8Array,
  selected: PublicLimits | undefined,
  context: PublicDecodeContext | undefined,
): PublicNotification;
export function parsePublicNotification(
  frame: Uint8Array,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): PublicNotification {
  const value = notification(bounded(frame, selected));
  requireRoute(value.method, context);
  if (value.method === "runtime.session.event") requireEventVersion(value.params.frame, context);
  if (value.method === "runtime.contributions.changed") {
    if (
      !context?.contributionMode ||
      frame.length > context.contributionMode.limits.frameBytes ||
      !fitsContributionEnvelope(value, context.contributionMode)
    )
      return invalid();
    validateContributionReplacement(value.params, context);
  }
  return value;
}
export function encodePublicNotification(
  value: PublicNotification,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): Uint8Array {
  const parsed = notification(asWire(value));
  const frame = encodeRpcNotification(parsed.method, asWire(parsed.params));
  parsePublicNotification(frame, selected, context);
  return frame;
}
const errorKind: Schema<PublicErrorKind> = (value) =>
  typeof value === "string" && errorKinds.some((kind) => kind === value)
    ? (value as PublicErrorKind)
    : invalid();
const errorData = object({ kind: errorKind });
const errorShape: Schema<{
  readonly code: number;
  readonly message: string;
  readonly data?: Infer<typeof errorData>;
}> = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
  const input = value as ControlObject;
  return Object.hasOwn(input, "data")
    ? object({ code: integer(Number.MIN_SAFE_INTEGER), message: label, data: errorData })(input)
    : object({ code: integer(Number.MIN_SAFE_INTEGER), message: label })(input);
};
export function parsePublicFailure(frame: Uint8Array, selected = PUBLIC_BOOTSTRAP_LIMITS) {
  return object({ jsonrpc: literal("2.0"), id: union(id, literal(null)), error: errorShape })(
    bounded(frame, selected),
  );
}
export function encodePublicFailure(
  requestId: string | null,
  error: Infer<typeof errorShape>,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
): Uint8Array {
  const frame = encodeRpcResponse(requestId === null ? null : id(requestId), { error });
  parsePublicFailure(frame, selected);
  return frame;
}

/** Descriptive negotiation only; transport authentication must already have happened elsewhere. */
const supportedFeatures: readonly string[] = [
  "core.session.v1",
  "core.events.v1",
  "core.file-approval.v1",
  "view.declarative.v1",
  "plugin.commands.v1",
  "plugin.contributions.v1",
  "view.rich.table.v1",
];
export function negotiatePublicHandshake(
  input: PublicParams<"client.handshake">,
): Pick<PublicResult<"client.handshake">, "protocol" | "features" | "interactions" | "limits"> {
  const peer = handshake(asWire(input));
  const chosen =
    peer.protocols.find((item) => item.major === 1 && item.minor === 1) ??
    peer.protocols.find((item) => item.major === 1 && item.minor === 0);
  if (!chosen) return refuse("unsupported-version");
  const supports = (feature: string) =>
    supportedFeatures.includes(feature) && (chosen.minor === 1 || !feature.startsWith("plugin."));
  if (peer.requiredFeatures.some((item) => !supports(item)))
    return refuse("unsupported-required-feature");
  const features = [...peer.requiredFeatures, ...peer.optionalFeatures.filter(supports)];
  return {
    protocol: { major: 1, minor: chosen.minor as 0 | 1 },
    features,
    interactions: [...peer.requiredInteractions, ...peer.optionalInteractions],
    limits: peer.limits,
  };
}

/** Verify correspondence only. A non-null handle is not evidence of current authority. */
export function validatePublicBindings(
  input: PublicSnapshot,
  bindings: readonly PublicViewBinding[],
): void {
  const current = snapshot(asWire(input));
  const checked = array(binding)(bindings as unknown as ControlValue);
  if (checked.length !== current.views.length) return invalid();
  const used = new Set<number>();
  for (const currentView of current.views) {
    if (!same(currentView.target.identity, current.identity)) return refuse("stale-identity");
    const index = checked.findIndex(
      (item, position) =>
        !used.has(position) &&
        same(item.target, currentView.target) &&
        same(item.execution, currentView.execution) &&
        same(item.scope, currentView.scope),
    );
    const local = checked[index];
    if (!local) return refuse("stale-target");
    used.add(index);
    const interactive = nodes(currentView.root).filter(
      (item) => item.kind === "button" || item.kind === "input" || item.kind === "choice",
    );
    if (
      local.actions.length !== interactive.length ||
      interactive.some((item) => !local.actions.some((entry) => entry.nodeId === item.nodeId))
    )
      return invalid();
  }
}

/** Check a supplied attachment-local binding without executing, consuming, or granting anything. */
export function matchPublicAction(
  input: PublicParams<"client.view.action">,
  attachmentId: string,
  currentView: PublicView,
  local: PublicViewBinding,
): void {
  const request = action(asWire(input));
  const descriptor = view(asWire(currentView));
  const admitted = binding(asWire(local));
  if (
    request.attachmentId !== id(attachmentId) ||
    !same(request.target, descriptor.target) ||
    !same(request.execution, descriptor.execution) ||
    !same(request.scope, descriptor.scope) ||
    !same(admitted.target, descriptor.target) ||
    !same(admitted.execution, descriptor.execution) ||
    !same(admitted.scope, descriptor.scope)
  )
    return refuse("stale-target");
  const handle = admitted.actions.find((entry) => entry.nodeId === request.nodeId)?.handle;
  if (!handle || handle.actionId !== request.actionId || handle.actionNonce !== request.actionNonce)
    return refuse("nonce-mismatch");
  const control = nodes(descriptor.root).find((item) => item.nodeId === request.nodeId);
  if (!control) return refuse("stale-target");
  if (control.kind === "button" && request.value.kind === "press") return;
  const value = request.value;
  if (
    control.kind === "choice" &&
    value.kind === "choice" &&
    control.options.some((option) => option.id === value.optionId)
  )
    return;
  if (
    control.kind === "input" &&
    request.value.kind === "input" &&
    Buffer.byteLength(request.value.text, "utf8") <= control.maxBytes
  )
    return;
  return invalid();
}

/** Inert history cursor: replay cannot install or mint attachment-local action bindings. */
export class PublicReplayCursor {
  readonly identity: PublicIdentity;
  #cursor: string;
  readonly #snapshotFloor: bigint;
  #last: PublicEventEnvelope | undefined;
  constructor(input: PublicSnapshot) {
    const initial = snapshot(asWire(input));
    this.identity = initial.identity;
    this.#cursor = initial.cursor;
    this.#snapshotFloor = BigInt(initial.cursor);
  }
  get cursor(): string {
    return this.#cursor;
  }
  apply(input: PublicEventEnvelope): "applied" | "duplicate" | "covered-by-snapshot" {
    const next = eventEnvelope(asWire(input));
    if (!same(next.identity, this.identity)) return refuse("stale-identity");
    const sequence = BigInt(next.cursor);
    const previous = BigInt(this.#cursor);
    if (sequence <= this.#snapshotFloor) return "covered-by-snapshot";
    if (sequence <= previous) {
      if (sequence === previous && same(next, this.#last)) return "duplicate";
      return refuse("repair-required");
    }
    if (sequence !== previous + 1n) return refuse("repair-required");
    this.#cursor = next.cursor;
    this.#last = next;
    return "applied";
  }
}

/** Page already-projected history, counting the full response envelope, never fragmenting events. */
export function pagePublicReplay(
  requestId: string,
  request: PublicParams<"client.session.replay">,
  retained: readonly PublicEventEnvelope[],
  selected: PublicLimits,
): PublicResult<"client.session.replay"> {
  const params = methods["client.session.replay"].params(asWire(request));
  const history = array(eventEnvelope)(retained as unknown as ControlValue);
  const events: PublicEventEnvelope[] = [];
  let current = params.afterCursor;
  const repair = (
    reason: "gap" | "conflict" | "history-changed" | "item-too-large",
  ): PublicResult<"client.session.replay"> => ({
    kind: "repair-required",
    identity: params.identity,
    reason,
  });
  const fits = (items: readonly PublicEventEnvelope[], last: string, more: boolean): boolean => {
    try {
      encodePublicResult(
        "client.session.replay",
        requestId,
        { kind: "events", identity: params.identity, events: items, cursor: last, more },
        selected,
      );
      return true;
    } catch (error) {
      if (
        (error instanceof PublicContractError && error.kind === "limit-exceeded") ||
        error instanceof SyntaxError
      )
        return false;
      throw error;
    }
  };
  let previous: PublicEventEnvelope | undefined;
  for (const item of history) {
    if (!same(item.identity, params.identity)) return repair("history-changed");
    if (previous && item.cursor === previous.cursor) {
      if (!same(item, previous)) return repair("conflict");
      continue;
    }
    if (previous && BigInt(item.cursor) !== BigInt(previous.cursor) + 1n) return repair("gap");
    previous = item;
    if (BigInt(item.cursor) <= BigInt(params.afterCursor)) continue;
    if (BigInt(item.cursor) !== BigInt(current) + 1n) return repair("gap");
    if (!fits([item], item.cursor, false)) return repair("item-too-large");
    if (events.length >= params.limit || !fits([...events, item], item.cursor, false)) {
      return { kind: "events", identity: params.identity, events, cursor: current, more: true };
    }
    events.push(item);
    current = item.cursor;
  }
  const result = {
    kind: "events",
    identity: params.identity,
    events,
    cursor: current,
    more: false,
  } as const;
  encodePublicResult("client.session.replay", requestId, result, selected);
  return result;
}
