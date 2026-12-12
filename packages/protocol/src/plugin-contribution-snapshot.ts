import {
  isPluginSlotSelections,
  type PluginSlotSelection,
} from "./plugin-customization-contract.ts";
import { oneOf } from "./value-guards.ts";
import { captureContributionData } from "./plugin-contribution-guards.ts";
import {
  fitsCapturedEnvelope,
  isCapturedDescriptor,
  negotiateContributions,
} from "./plugin-contribution-validation.ts";
import {
  type ContributionDescriptor,
  type ContributionMode,
} from "./plugin-contribution-contract.ts";
import { isPluginHostId, isPluginHostPackage } from "./plugin-host-guards.ts";
import { type PluginHostPackage } from "./plugin-host-contract.ts";
import {
  getPublicClientNodeInteractions,
  isPublicClientInteraction,
  isPublicRichView,
  type PublicClientNode,
} from "./public-session-nodes.ts";
import { PUBLIC_INTERACTION_KINDS } from "./public-session-schema.ts";
import {
  type PublicExecution,
  type PublicIdentity,
  type PublicView,
} from "./public-session-methods.ts";
import { parseControlFrame } from "./session-contract.ts";

// Values only: selected capabilities and attributed IDs are not authentication or authority.
export type ContributionIdentity = PublicIdentity;
export interface ContributionCursor {
  readonly streamId: string;
  readonly sequence: string;
}
export interface ContributionRegistrationKey {
  readonly origin: string;
  readonly packageId: string;
  readonly contributionId: string;
  readonly generation: string;
}
export type ContributionRegistryState =
  | "described"
  | "eligible"
  | "draining"
  | "detached"
  | "disposed";
export interface ContributionRecord {
  readonly key: ContributionRegistrationKey;
  readonly package: PluginHostPackage;
  readonly registrationId: string;
  readonly revision: string;
  readonly state: ContributionRegistryState;
  readonly descriptor: ContributionDescriptor;
}
export type ContributionDelivery =
  | { readonly kind: "panel"; readonly view: PublicView }
  | {
      readonly kind: "form";
      readonly view: PublicView;
      readonly fieldNodeIds: readonly string[];
      readonly submitNodeId: string;
    }
  | { readonly kind: "choices"; readonly view: PublicView; readonly choiceNodeId: string }
  | {
      readonly kind: "notification";
      readonly target: {
        readonly identity: PublicIdentity;
        readonly operationId: string | null;
      };
      readonly execution: Omit<PublicExecution, "runId"> & { readonly runId: string | null };
      readonly key: ContributionRegistrationKey;
      readonly severity: "info" | "warning" | "error";
      readonly text: string;
    };
export interface ContributionSnapshot {
  readonly identity: ContributionIdentity;
  readonly cursor: ContributionCursor;
  readonly registryRevision: string;
  readonly configRevision: string;
  readonly records: readonly ContributionRecord[];
  readonly layout?: readonly PluginSlotSelection[];
  readonly deliveries: readonly {
    readonly deliveryId: string;
    readonly delivery: ContributionDelivery;
  }[];
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, names: readonly string[]): boolean {
  return (
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}
function ids(value: unknown, names: readonly string[]): value is Record<string, string> {
  return object(value) && exact(value, names) && names.every((name) => isPluginHostId(value[name]));
}
function text(value: unknown): value is string {
  return typeof value === "string" && Buffer.byteLength(value, "utf8") <= 65536;
}
function identity(value: unknown): value is ContributionIdentity {
  return ids(value, ["runtimeId", "historyId", "sessionId"]);
}
function cursor(value: unknown): value is ContributionCursor {
  return (
    object(value) &&
    exact(value, ["streamId", "sequence"]) &&
    isPluginHostId(value["streamId"]) &&
    typeof value["sequence"] === "string" &&
    value["sequence"].length <= 128 &&
    /^(0|[1-9][0-9]*)$/u.test(value["sequence"])
  );
}
function key(value: unknown): value is ContributionRegistrationKey {
  return ids(value, ["origin", "packageId", "contributionId", "generation"]);
}
function execution(value: unknown): value is PublicExecution {
  return ids(value, ["profileId", "runId", "generation", "configRevision"]);
}
function target(value: unknown): value is PublicView["target"] {
  return (
    object(value) &&
    exact(value, ["identity", "operationId"]) &&
    identity(value["identity"]) &&
    isPluginHostId(value["operationId"])
  );
}
// A fresh validated mode, so later checks never read the caller's mode object.
function validMode(mode: ContributionMode): ContributionMode | undefined {
  const value = captureContributionData(mode);
  if (
    !object(value) ||
    !exact(value, ["protocol", "features", "interactions", "limits"]) ||
    !object(value["protocol"]) ||
    !exact(value["protocol"], ["major", "minor"]) ||
    value["protocol"]["major"] !== 1 ||
    (value["protocol"]["minor"] !== 0 && value["protocol"]["minor"] !== 1) ||
    !Array.isArray(value["features"]) ||
    !Array.isArray(value["interactions"]) ||
    !value["interactions"].every(isPublicClientInteraction)
  )
    return undefined;
  const selected = negotiateContributions(
    {
      protocols: [value["protocol"]],
      requiredFeatures: value["features"],
      optionalFeatures: [],
      requiredInteractions: value["interactions"],
      optionalInteractions: [],
      limits: value["limits"],
    },
    value,
    "client",
  );
  return selected.status === "selected" &&
    selected.mode.features.length === value["features"].length &&
    selected.mode.features.includes("contribution.registry.v1")
    ? selected.mode
    : undefined;
}
function record(value: unknown, mode: ContributionMode): value is ContributionRecord {
  return (
    object(value) &&
    exact(value, ["key", "package", "registrationId", "revision", "state", "descriptor"]) &&
    key(value["key"]) &&
    isPluginHostPackage(value["package"]) &&
    isPluginHostId(value["registrationId"]) &&
    isPluginHostId(value["revision"]) &&
    oneOf(["described", "eligible", "draining", "detached", "disposed"], value["state"]) &&
    isCapturedDescriptor(value["descriptor"], mode) &&
    value["key"].origin === value["package"].origin &&
    value["key"].packageId === value["package"].id &&
    value["key"].contributionId === value["descriptor"].contributionId
  );
}
function view(value: unknown): value is PublicView {
  if (
    !object(value) ||
    !exact(value, [
      "target",
      "scope",
      "execution",
      "requiredInteractions",
      "fallback",
      "root",
      ...(Object.hasOwn(value, "rich") ? ["rich"] : []),
    ]) ||
    (Object.hasOwn(value, "rich") && !isPublicRichView(value["rich"])) ||
    !target(value["target"]) ||
    !execution(value["execution"]) ||
    !ids(value["scope"], ["pluginId", "pluginGeneration", "viewId", "viewRevision"]) ||
    !Array.isArray(value["requiredInteractions"]) ||
    value["requiredInteractions"].length > PUBLIC_INTERACTION_KINDS ||
    !value["requiredInteractions"].every(isPublicClientInteraction) ||
    new Set(value["requiredInteractions"]).size !== value["requiredInteractions"].length ||
    !object(value["fallback"]) ||
    !exact(value["fallback"], ["kind", "text"]) ||
    value["fallback"]["kind"] !== "text" ||
    !text(value["fallback"]["text"])
  )
    return false;
  const actual = getPublicClientNodeInteractions(value["root"]);
  const required = value["requiredInteractions"];
  return (
    actual !== null &&
    actual.length === required.length &&
    actual.every((kind) => required.includes(kind))
  );
}
function nodeMap(root: PublicClientNode): ReadonlyMap<string, PublicClientNode> {
  const result = new Map<string, PublicClientNode>();
  const visit = (node: PublicClientNode) => {
    result.set(node.nodeId, node);
    if (node.kind === "group") node.children.forEach(visit);
  };
  visit(root);
  return result;
}
function delivery(value: unknown): value is ContributionDelivery {
  if (!object(value)) return false;
  if (value["kind"] === "notification")
    return (
      exact(value, ["kind", "target", "execution", "key", "severity", "text"]) &&
      ((target(value["target"]) && execution(value["execution"])) ||
        (object(value["target"]) &&
          exact(value["target"], ["identity", "operationId"]) &&
          identity(value["target"]["identity"]) &&
          value["target"]["operationId"] === null &&
          object(value["execution"]) &&
          exact(value["execution"], ["profileId", "runId", "generation", "configRevision"]) &&
          value["execution"]["runId"] === null &&
          isPluginHostId(value["execution"]["profileId"]) &&
          isPluginHostId(value["execution"]["generation"]) &&
          isPluginHostId(value["execution"]["configRevision"]))) &&
      key(value["key"]) &&
      oneOf(["info", "warning", "error"], value["severity"]) &&
      text(value["text"])
    );
  if (!view(value["view"])) return false;
  const nodes = nodeMap(value["view"].root);
  switch (value["kind"]) {
    case "panel":
      return exact(value, ["kind", "view"]);
    case "form": {
      const fields = value["fieldNodeIds"];
      return (
        exact(value, ["kind", "view", "fieldNodeIds", "submitNodeId"]) &&
        Array.isArray(fields) &&
        fields.length > 0 &&
        fields.length <= 16 &&
        fields.every(isPluginHostId) &&
        new Set(fields).size === fields.length &&
        fields.every((id) => ["input", "choice"].includes(nodes.get(id)?.kind ?? "")) &&
        isPluginHostId(value["submitNodeId"]) &&
        nodes.get(value["submitNodeId"])?.kind === "button"
      );
    }
    case "choices":
      return (
        exact(value, ["kind", "view", "choiceNodeId"]) &&
        isPluginHostId(value["choiceNodeId"]) &&
        nodes.get(value["choiceNodeId"])?.kind === "choice"
      );
    default:
      return false;
  }
}
function captured<T>(
  input: unknown,
  mode: ContributionMode,
  validate: (value: unknown, mode: ContributionMode) => value is T,
): T | undefined {
  const modeData = validMode(mode);
  if (modeData === undefined) return undefined;
  const value = captureContributionData(input);
  return value !== undefined && fitsCapturedEnvelope(value, modeData) && validate(value, modeData)
    ? value
    : undefined;
}

function captureContributionCursor(input: unknown): ContributionCursor | undefined {
  const value = captureContributionData(input);
  return cursor(value) ? value : undefined;
}
export function isContributionCursor(input: unknown): input is ContributionCursor {
  return captureContributionCursor(input) !== undefined;
}
export function captureContributionRecord(
  input: unknown,
  mode: ContributionMode,
): ContributionRecord | undefined {
  return captured(input, mode, record);
}
export function isContributionRecord(
  input: unknown,
  mode: ContributionMode,
): input is ContributionRecord {
  return captureContributionRecord(input, mode) !== undefined;
}
export function captureContributionDelivery(
  input: unknown,
  mode: ContributionMode,
): ContributionDelivery | undefined {
  return validMode(mode)?.features.includes("contribution.portable.v1")
    ? captured(input, mode, delivery)
    : undefined;
}
export function isContributionDelivery(
  input: unknown,
  mode: ContributionMode,
): input is ContributionDelivery {
  return captureContributionDelivery(input, mode) !== undefined;
}

function snapshot(value: unknown, mode: ContributionMode): value is ContributionSnapshot {
  if (
    !object(value) ||
    !exact(value, [
      "identity",
      "cursor",
      "registryRevision",
      "configRevision",
      "records",
      "deliveries",
      ...(value["layout"] === undefined ? [] : ["layout"]),
    ]) ||
    !identity(value["identity"]) ||
    !cursor(value["cursor"]) ||
    !isPluginHostId(value["registryRevision"]) ||
    !isPluginHostId(value["configRevision"]) ||
    (value["layout"] !== undefined && !isPluginSlotSelections(value["layout"])) ||
    !Array.isArray(value["records"]) ||
    value["records"].length > 128 ||
    !value["records"].every((item): item is ContributionRecord => record(item, mode)) ||
    !Array.isArray(value["deliveries"]) ||
    value["deliveries"].length > 128 ||
    (!mode.features.includes("contribution.portable.v1") && value["deliveries"].length !== 0)
  )
    return false;
  const records = value["records"];
  const snapshotIdentity = value["identity"];
  if (
    new Set(records.map((item) => item.registrationId)).size !== records.length ||
    new Set(
      records.map((item) =>
        JSON.stringify([
          item.key.origin,
          item.key.packageId,
          item.key.contributionId,
          item.key.generation,
        ]),
      ),
    ).size !== records.length
  )
    return false;
  const configurations = new Set<string>();
  const packages = new Map<string, PluginHostPackage>();
  for (const item of records) {
    const namespace = JSON.stringify([item.key.origin, item.key.packageId, item.key.generation]);
    const previous = packages.get(namespace);
    if (
      previous !== undefined &&
      (previous.digest !== item.package.digest ||
        previous.version.major !== item.package.version.major ||
        previous.version.minor !== item.package.version.minor ||
        previous.version.patch !== item.package.version.patch)
    )
      return false;
    packages.set(namespace, item.package);
    if (item.descriptor.kind !== "configuration") continue;
    if (configurations.has(namespace)) return false;
    configurations.add(namespace);
  }
  const deliveryIds = new Set<string>();
  return value["deliveries"].every((item) => {
    if (
      !object(item) ||
      !exact(item, ["deliveryId", "delivery"]) ||
      !isPluginHostId(item["deliveryId"]) ||
      deliveryIds.has(item["deliveryId"]) ||
      !delivery(item["delivery"])
    )
      return false;
    deliveryIds.add(item["deliveryId"]);
    const deliveredIdentity =
      item["delivery"].kind === "notification"
        ? item["delivery"].target.identity
        : item["delivery"].view.target.identity;
    return (
      deliveredIdentity.runtimeId === snapshotIdentity.runtimeId &&
      deliveredIdentity.historyId === snapshotIdentity.historyId &&
      deliveredIdentity.sessionId === snapshotIdentity.sessionId
    );
  });
}

// Extension codecs pass only these inherited fields and their explicitly selected inherited mode.
// They must separately validate their fields and the complete outer frame, not just this base.
export function captureContributionSnapshotBase(
  input: unknown,
  mode: ContributionMode,
): ContributionSnapshot | undefined {
  return captured(input, mode, snapshot);
}
export function captureContributionSnapshot(
  input: unknown,
  mode: ContributionMode,
): ContributionSnapshot | undefined {
  return captureContributionSnapshotBase(input, mode);
}
export function isContributionSnapshot(
  input: unknown,
  mode: ContributionMode,
): input is ContributionSnapshot {
  return captureContributionSnapshot(input, mode) !== undefined;
}
export function encodeContributionSnapshot(
  input: ContributionSnapshot,
  mode: ContributionMode,
): Uint8Array {
  const value = captureContributionSnapshot(input, mode);
  if (value === undefined) throw new TypeError("invalid contribution snapshot");
  const frame = new TextEncoder().encode(`${JSON.stringify(value)}\n`);
  if (frame.byteLength > mode.limits.frameBytes)
    throw new TypeError("invalid contribution snapshot");
  return frame;
}
export function decodeContributionSnapshot(
  frame: Uint8Array,
  mode: ContributionMode,
): ContributionSnapshot {
  if (validMode(mode) === undefined || frame.byteLength > mode.limits.frameBytes)
    throw new TypeError("invalid contribution snapshot");
  const value = captureContributionSnapshot(parseControlFrame(frame).value, mode);
  if (value === undefined) throw new TypeError("invalid contribution snapshot");
  return value;
}
