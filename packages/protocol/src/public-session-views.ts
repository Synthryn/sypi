import { type ContributionSnapshot } from "./plugin-contribution-snapshot.ts";
import { isPluginHostJson } from "./plugin-host-guards.ts";
import { type PluginHostJson } from "./plugin-host-contract.ts";
import {
  type Schema,
  type Infer,
  invalid,
  literal,
  object,
  array,
  union,
  unique,
  id,
  revision,
  content,
  cursor,
  protocol,
  version,
  identity,
  execution,
  limits,
  interactions,
  identifiers,
  target,
  operation,
  approval,
  decision,
  scope,
} from "./public-session-schema.ts";
import {
  type PublicNode,
  node,
  nodes,
  richTable,
  type PublicRichView,
} from "./public-session-nodes.ts";
import { refuse, same } from "./public-session-errors.ts";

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
export const contribution: typeof contributionShape = (value) => {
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
export const view: typeof viewShape = (value) => {
  const result = viewShape(value);
  coverage(result.root, result.requiredInteractions);
  return result;
};
const actionHandle = object({ actionId: id, actionNonce: id });
export const binding = object({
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
export const snapshot: typeof snapshotShape = (value) => {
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
export const eventEnvelope: typeof eventEnvelopeShape = (value) => {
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
export const repairReason = union(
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
export const action = object({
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
export const handshake: typeof handshakeShape = (value) => {
  const peer = handshakeShape(value);
  if (
    peer.requiredFeatures.some((item) => peer.optionalFeatures.includes(item)) ||
    peer.requiredInteractions.some((item) => peer.optionalInteractions.includes(item))
  )
    return invalid();
  return peer;
};
export const handshakeResult = object({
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
// The enclosing codec applies the selected contribution mode and complete frame bounds: both
// parsePublicResult and parsePublicNotification reject the frame without a mode.
export const contributionSnapshot: Schema<ContributionSnapshot> = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- shape is verified by that mode-aware check
      (value as unknown as ContributionSnapshot)
    : invalid();
export const commandFields = {
  attachmentId: id,
  command: object({ registrationId: id, expectedRevision: revision }),
  submissionId: id,
  profileId: id,
  expectedConfigRevision: revision,
  arguments: commandArguments,
};
export const plainCommand = object(commandFields);
