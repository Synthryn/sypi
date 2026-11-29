import {
  isToolSchema,
  type ToolSchema,
  type PluginLoopDescriptor,
  type PluginModelDeclaration,
} from "./plugin-customization-contract.ts";
import { types } from "node:util";
import {
  isPluginHostHandler,
  isPluginHostId,
  isPluginHostRevision,
  type PluginHostHandler,
  type PluginHostId,
  type PluginHostRevision,
} from "./plugin-host-contract.ts";
import {
  isPluginObserverPhase,
  type PluginTransformPhase,
  type PluginObserverPhase,
} from "./plugin-hooks-contract.ts";
import {
  getPublicClientNodeInteractions,
  isPublicClientInteraction,
  PUBLIC_INTERACTION_KINDS,
  isPublicClientNode,
  isPublicRichView,
  type PublicClientInteraction,
  type PublicClientNode,
  type PublicRichView,
} from "./public-session-contract.ts";

export type ContributionFeature =
  | "contribution.registry.v1"
  | "contribution.portable.v1"
  | "contribution.observers.v1"
  | "contribution.hooks.v1"
  | "contribution.metadata.v1"
  | "contribution.workflow-reviewer.v1"
  | "contribution.ui-composition.v1";
export type ContributionInteraction = PublicClientInteraction;
export interface ContributionVersion {
  readonly major: 1;
  readonly minor: 0 | 1;
}
export interface ContributionLimits {
  readonly frameBytes: number;
  readonly nesting: number;
  readonly collectionEntries: number;
  readonly queueEvents: number;
}
export interface ContributionMode {
  readonly protocol: ContributionVersion;
  readonly features: readonly ContributionFeature[];
  readonly interactions: readonly ContributionInteraction[];
  readonly limits: ContributionLimits;
}
export const portableContributionMode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: [
    "contribution.registry.v1",
    "contribution.portable.v1",
    "contribution.ui-composition.v1",
    "contribution.observers.v1",
    "contribution.hooks.v1",
    "contribution.metadata.v1",
  ],
  interactions: [
    "text",
    "group",
    "choice",
    "input",
    "button",
    "diff",
    "table",
    "code",
    "image",
    "progress",
    "badges",
  ],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
export interface ContributionHandshake {
  readonly protocols: readonly { readonly major: number; readonly minor: number }[];
  readonly requiredFeatures: readonly ContributionFeature[];
  readonly optionalFeatures: readonly ContributionFeature[];
  readonly requiredInteractions: readonly ContributionInteraction[];
  readonly optionalInteractions: readonly ContributionInteraction[];
  readonly limits: ContributionLimits;
}
export type ContributionFailure =
  | "invalid-descriptor"
  | "unsupported-version"
  | "unsupported-required-feature"
  | "unsupported-required-interaction"
  | "unsupported-family"
  | "limit-exceeded";
export type ContributionNegotiation =
  | { readonly status: "selected"; readonly mode: ContributionMode }
  | { readonly status: "rejected"; readonly reason: ContributionFailure };
export interface ContributionPlacement {
  readonly surface: "command-palette" | "session-panel" | "running-work" | "notification";
  readonly position: number;
}
export interface ContributionUIPlacement {
  readonly slot: "top" | "bottom" | "left" | "right" | "main-replacement";
  readonly position: number;
}
export interface ContributionReference {
  readonly registrationId: PluginHostId;
  readonly expectedRevision: PluginHostRevision;
}
export interface ContributionFallback {
  readonly kind: "text";
  readonly text: string;
}
export type ContributionConfigType =
  | { readonly kind: "boolean" }
  | { readonly kind: "integer"; readonly min: number; readonly max: number }
  | { readonly kind: "text"; readonly maxBytes: number }
  | { readonly kind: "enum"; readonly options: readonly string[] };
export type ContributionConfigValue = boolean | number | string;
export interface ContributionConfigField {
  readonly key: PluginHostId;
  readonly label: string;
  readonly type: ContributionConfigType;
  readonly default:
    | { readonly kind: "none" }
    | { readonly kind: "value"; readonly value: ContributionConfigValue };
}
type NamedContribution = { readonly contributionId: PluginHostId };
export type ContributionDescriptor = NamedContribution &
  (
    | PluginLoopDescriptor
    | {
        readonly kind: "command";
        readonly name: string;
        readonly description: string;
        /** Filled from the reviewed manifest; see `PluginManifestCommand`. */
        readonly icon?: string;
        readonly aliases?: readonly string[];
        readonly handler: PluginHostHandler;
        readonly placement: ContributionPlacement;
      }
    | {
        readonly kind: "tool";
        readonly description: string;
        readonly handler: PluginHostHandler;
        readonly inputSchemaRevision: PluginHostRevision;
        readonly outputSchemaRevision: PluginHostRevision;
        readonly inputSchema: ToolSchema;
        readonly outputSchema: ToolSchema;
        /** `everyCall`: each call is approved on its own; no session or saved grant covers a later one. */
        readonly consent: {
          readonly family: "plugin";
          readonly capability: "tool.invoke";
          readonly everyCall?: true;
          /** Declared by the package: the tool changes nothing outside its own state (plan mode lets it run). */
          readonly readOnly?: true;
        };
      }
    | {
        readonly kind: "notification";
        readonly severity: "info" | "warning" | "error";
        readonly fallback: ContributionFallback;
      }
    | {
        readonly kind: "view";
        readonly viewId: PluginHostId;
        readonly placement: ContributionPlacement;
        readonly requiredInteractions: readonly ContributionInteraction[];
        readonly fallback: ContributionFallback;
        readonly root: PublicClientNode;
        readonly rich?: PublicRichView;
        readonly actionHandler?: PluginHostHandler | null;
      }
    | {
        readonly kind: "component";
        readonly placement: ContributionUIPlacement;
        readonly requiredInteractions: readonly ContributionInteraction[];
        readonly fallback: ContributionFallback;
        readonly root: PublicClientNode;
      }
    | {
        readonly kind: "observer";
        readonly phase: PluginObserverPhase;
        readonly handler: PluginHostHandler;
        /** `message.committed` only: the observer asks to be given the committed text. */
        readonly includeText?: true;
      }
    | {
        readonly kind: "transforming-hook";
        readonly phase: PluginTransformPhase;
        readonly handler: PluginHostHandler;
      }
    | {
        readonly kind: "controller";
        readonly phase: "run.before_settle";
        readonly handler: PluginHostHandler;
      }
    | {
        readonly kind: "provider";
        readonly label: string;
        readonly family:
          | "responses"
          | "messages"
          | "generate-content"
          | "chat-completions"
          | "bedrock-converse";
        readonly capabilities: readonly {
          readonly name: "text-input" | "text-output" | "tool-calls" | "streaming" | "cancellation";
          readonly status: "claimed" | "unknown";
        }[];
        readonly adapterContract: "provider.normalized.v1";
        readonly prepare: PluginHostHandler;
        readonly complete: PluginHostHandler;
        readonly models: readonly PluginModelDeclaration[];
      }
    | { readonly kind: "configuration"; readonly fields: readonly ContributionConfigField[] }
    | {
        readonly kind: "session-event";
        readonly phase:
          | "session.opened"
          | "session.attached"
          | "session.detached"
          | "session.closed";
        readonly handler: PluginHostHandler;
      }
    | {
        readonly kind: "workflow";
        readonly label: string;
        readonly route: ContributionReference & { readonly kind: "run-controller" };
      }
    | {
        readonly kind: "reviewer";
        readonly label: string;
        readonly target: "command-review";
        readonly adapterContract: PluginHostRevision;
        readonly supportedCriteria: readonly ["maximum-risk"];
      }
    | {
        readonly kind: "layout";
        readonly placement: ContributionUIPlacement;
        readonly style: { readonly direction: "row" | "column"; readonly gap: number };
        readonly components: readonly PluginHostId[];
        readonly fallback: ContributionFallback;
      }
    | {
        readonly kind: "navigation";
        readonly placement: ContributionUIPlacement;
        readonly label: string;
        readonly target: ContributionReference;
        readonly fallback: ContributionFallback;
      }
  );
export type ContributionMutation =
  | { readonly kind: "add"; readonly descriptor: ContributionDescriptor }
  | {
      readonly kind: "replace";
      readonly registrationId: string;
      readonly expectedRevision: string;
      readonly descriptor: ContributionDescriptor;
    }
  | {
      readonly kind: "move";
      readonly registrationId: string;
      readonly expectedRevision: string;
      readonly placement: ContributionPlacement | ContributionUIPlacement;
    }
  | {
      readonly kind: "remove" | "dispose";
      readonly registrationId: string;
      readonly expectedRevision: string;
    };
export interface ContributionMutationResult {
  readonly kind: "added" | "replaced" | "moved" | "removed" | "disposed" | "unchanged";
  readonly registrationId: string;
  readonly revision: string;
  readonly state: "described" | "eligible" | "draining" | "detached" | "disposed";
}
export type ContributionRegistryError =
  | "revision-conflict"
  | "identity-conflict"
  | "unknown-registration"
  | "stale-generation"
  | "not-authorized"
  | "undeclared-contribution"
  | "unsupported-family"
  | "limit-exceeded"
  | "already-disposed"
  | "invalid-descriptor";
export type ContributionRegistryResult =
  | {
      readonly status: "described";
      readonly registryRevision: string;
      readonly results: readonly ContributionMutationResult[];
    }
  | { readonly status: "rejected"; readonly reason: ContributionRegistryError };

const features: readonly ContributionFeature[] = [
  "contribution.registry.v1",
  "contribution.portable.v1",
  "contribution.observers.v1",
  "contribution.hooks.v1",
  "contribution.metadata.v1",
  "contribution.workflow-reviewer.v1",
  "contribution.ui-composition.v1",
];
const interactions: readonly ContributionInteraction[] = [
  "text",
  "group",
  "choice",
  "input",
  "button",
  "diff",
  "table",
  "code",
  "image",
  "progress",
  "badges",
];

// Inspect descriptors before reading values: metadata must never invoke accessors or proxy traps.
export function captureContributionData(value: unknown): unknown {
  let remaining = 65536;
  const capture = (item: unknown, depth: number): unknown => {
    if (--remaining < 0 || depth > 32) throw new TypeError("invalid contribution data");
    if (item === null || typeof item === "boolean") return item;
    if (typeof item === "number" && Number.isSafeInteger(item)) return item;
    if (typeof item === "string" && text(item, 65536)) {
      remaining -= new TextEncoder().encode(item).length;
      if (remaining < 0) throw new TypeError("invalid contribution data");
      return item;
    }
    if (typeof item !== "object" || item === null || types.isProxy(item))
      throw new TypeError("invalid contribution data");
    const array = Array.isArray(item);
    const prototype = Object.getPrototypeOf(item);
    if (
      array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype
    )
      throw new TypeError("invalid contribution data");
    const descriptors = Object.getOwnPropertyDescriptors(item);
    const names = Reflect.ownKeys(descriptors);
    if (names.some((name) => typeof name !== "string"))
      throw new TypeError("invalid contribution data");
    if (array) {
      const length = descriptors["length"]?.value;
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > 128 ||
        names.length !== length + 1
      )
        throw new TypeError("invalid contribution data");
      const result: unknown[] = [];
      for (let index = 0; index < length; index++) {
        const descriptor = descriptors[String(index)];
        if (
          descriptor === undefined ||
          !Object.hasOwn(descriptor, "value") ||
          !descriptor.enumerable
        )
          throw new TypeError("invalid contribution data");
        result.push(capture(descriptor.value, depth + 1));
      }
      return result;
    }
    if (names.length > 128) throw new TypeError("invalid contribution data");
    const result: Record<string, unknown> = Object.create(null);
    for (const name of names) {
      if (typeof name !== "string" || !text(name, 256))
        throw new TypeError("invalid contribution data");
      remaining -= new TextEncoder().encode(name).length;
      if (remaining < 0) throw new TypeError("invalid contribution data");
      const descriptor = descriptors[name];
      if (descriptor === undefined || !Object.hasOwn(descriptor, "value") || !descriptor.enumerable)
        throw new TypeError("invalid contribution data");
      result[name] = capture(descriptor.value, depth + 1);
    }
    return result;
  };
  try {
    const result = capture(value, 0);
    return new TextEncoder().encode(JSON.stringify(result)).length <= 65536 ? result : undefined;
  } catch {
    return undefined;
  }
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** The shape of a slash name (and of an alias) and of a semantic icon id. */
export const COMMAND_NAME = /^[a-z][a-z0-9-]{0,63}$/u;
export const COMMAND_ICON = /^[a-z][A-Za-z0-9.-]{0,47}$/u;
function keys(value: Record<string, unknown>, names: readonly string[]): boolean {
  return (
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
function text(value: unknown, max: number): value is string {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > max) return false;
  for (const character of value) {
    const point = character.codePointAt(0);
    if (point !== undefined && point >= 0xd800 && point <= 0xdfff) return false;
  }
  return true;
}
function oneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && options.some((option) => option === value);
}
function list(value: unknown, max: number): value is unknown[] {
  return Array.isArray(value) && value.length <= max;
}
function unique(value: readonly unknown[]): boolean {
  return new Set(value).size === value.length;
}
function limits(value: unknown): value is ContributionLimits {
  return (
    object(value) &&
    keys(value, ["frameBytes", "nesting", "collectionEntries", "queueEvents"]) &&
    integer(value["frameBytes"], 1024, 65536) &&
    integer(value["nesting"], 4, 16) &&
    integer(value["collectionEntries"], 1, 128) &&
    integer(value["queueEvents"], 1, 32)
  );
}

// Negotiation is a shape/capability intersection, never channel authentication or activation.
export function negotiateContributions(
  input: unknown,
  available: ContributionMode,
  peer: "client" | "plugin",
): ContributionNegotiation {
  const value = captureContributionData(input);
  const availableData = captureContributionData(available);
  if (availableData === undefined) return { status: "rejected", reason: "invalid-descriptor" };
  available = availableData as ContributionMode;
  if (
    !object(value) ||
    !keys(value, [
      "protocols",
      "requiredFeatures",
      "optionalFeatures",
      "requiredInteractions",
      "optionalInteractions",
      "limits",
    ]) ||
    !limits(value["limits"])
  )
    return { status: "rejected", reason: "invalid-descriptor" };
  const protocols = value["protocols"];
  if (
    !list(protocols, 16) ||
    protocols.length === 0 ||
    !protocols.every(
      (item) =>
        object(item) &&
        keys(item, ["major", "minor"]) &&
        integer(item["major"], 0, 65535) &&
        integer(item["minor"], 0, 65535),
    ) ||
    !unique(
      protocols.map((item) => (object(item) ? JSON.stringify([item["major"], item["minor"]]) : "")),
    )
  )
    return { status: "rejected", reason: "invalid-descriptor" };
  const minor = [1, 0].find(
    (candidate) =>
      candidate <= available.protocol.minor &&
      protocols.some((item) => object(item) && item["major"] === 1 && item["minor"] === candidate),
  );
  if (minor !== 0 && minor !== 1) return { status: "rejected", reason: "unsupported-version" };
  const required = value["requiredFeatures"];
  const optional = value["optionalFeatures"];
  const requiredInteractions = value["requiredInteractions"];
  const optionalInteractions = value["optionalInteractions"];
  if (
    !list(required, minor === 0 ? 2 : 7) ||
    !list(optional, minor === 0 ? 2 : 7) ||
    !required.every((item) => oneOf(item, features)) ||
    !optional.every((item) => oneOf(item, minor === 0 ? features.slice(0, 2) : features)) ||
    !unique([...required, ...optional]) ||
    !list(requiredInteractions, PUBLIC_INTERACTION_KINDS) ||
    !list(optionalInteractions, PUBLIC_INTERACTION_KINDS) ||
    !requiredInteractions.every((item) => oneOf(item, interactions)) ||
    !optionalInteractions.every((item) => oneOf(item, interactions)) ||
    !unique([...requiredInteractions, ...optionalInteractions]) ||
    (minor === 0 &&
      peer === "plugin" &&
      requiredInteractions.length + optionalInteractions.length !== 0)
  )
    return { status: "rejected", reason: "invalid-descriptor" };
  const supported = available.features.filter(
    (feature) => minor === 1 || features.indexOf(feature) < 2,
  );
  if (required.some((feature) => !supported.includes(feature)))
    return { status: "rejected", reason: "unsupported-required-feature" };
  if (requiredInteractions.some((interaction) => !available.interactions.includes(interaction)))
    return { status: "rejected", reason: "unsupported-required-interaction" };
  const selected = features.filter(
    (feature) => supported.includes(feature) && [...required, ...optional].includes(feature),
  );
  // Dependencies must be explicitly offered; optional dependents may be omitted, required ones fail.
  for (const feature of selected.slice()) {
    const missing =
      (feature !== "contribution.registry.v1" && !selected.includes("contribution.registry.v1")) ||
      (feature === "contribution.ui-composition.v1" &&
        !selected.includes("contribution.portable.v1"));
    if (missing) {
      if (required.includes(feature))
        return { status: "rejected", reason: "unsupported-required-feature" };
      selected.splice(selected.indexOf(feature), 1);
    }
  }
  return {
    status: "selected",
    mode: {
      protocol: { major: 1, minor },
      features: selected,
      interactions: interactions.filter(
        (item) =>
          available.interactions.includes(item) &&
          [...requiredInteractions, ...optionalInteractions].includes(item),
      ),
      limits: {
        frameBytes: Math.min(value["limits"].frameBytes, available.limits.frameBytes),
        nesting: Math.min(value["limits"].nesting, available.limits.nesting),
        collectionEntries: Math.min(
          value["limits"].collectionEntries,
          available.limits.collectionEntries,
        ),
        queueEvents: Math.min(value["limits"].queueEvents, available.limits.queueEvents),
      },
    },
  };
}

export function contributionFeatureForKind(kind: string): ContributionFeature | undefined {
  switch (kind) {
    case "command":
    case "tool":
    case "view":
    case "notification":
      return "contribution.registry.v1";
    case "observer":
      return "contribution.observers.v1";
    case "transforming-hook":
    case "controller":
    case "loop":
      return "contribution.hooks.v1";
    case "provider":
    case "configuration":
    case "session-event":
      return "contribution.metadata.v1";
    case "workflow":
    case "reviewer":
      return "contribution.workflow-reviewer.v1";
    case "layout":
    case "component":
    case "navigation":
      return "contribution.ui-composition.v1";
    default:
      return undefined;
  }
}
function placement(value: unknown, ui: boolean): boolean {
  return (
    object(value) &&
    keys(value, [ui ? "slot" : "surface", "position"]) &&
    integer(value["position"], 0, 31) &&
    (ui
      ? oneOf(value["slot"], ["top", "bottom", "left", "right", "main-replacement"])
      : oneOf(value["surface"], [
          "command-palette",
          "session-panel",
          "running-work",
          "notification",
        ]))
  );
}
function fallback(value: unknown): value is ContributionFallback {
  return (
    object(value) &&
    keys(value, ["kind", "text"]) &&
    value["kind"] === "text" &&
    text(value["text"], 65536)
  );
}
function reference(value: unknown): value is ContributionReference {
  return (
    object(value) &&
    keys(value, ["registrationId", "expectedRevision"]) &&
    isPluginHostId(value["registrationId"]) &&
    isPluginHostRevision(value["expectedRevision"])
  );
}
export function isContributionConfigType(value: unknown): value is ContributionConfigType {
  value = captureContributionData(value);
  if (value === undefined) return false;
  if (!object(value)) return false;
  switch (value["kind"]) {
    case "boolean":
      return keys(value, ["kind"]);
    case "integer":
      return (
        keys(value, ["kind", "min", "max"]) &&
        integer(value["min"], Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) &&
        integer(value["max"], value["min"], Number.MAX_SAFE_INTEGER)
      );
    case "text":
      return keys(value, ["kind", "maxBytes"]) && integer(value["maxBytes"], 1, 1024);
    case "enum":
      return (
        keys(value, ["kind", "options"]) &&
        list(value["options"], 16) &&
        value["options"].length > 0 &&
        value["options"].every((item) => text(item, 128) && item.length > 0) &&
        unique(value["options"])
      );
    default:
      return false;
  }
}
export function isContributionConfigValue(
  value: unknown,
  type: ContributionConfigType,
): value is ContributionConfigValue {
  value = captureContributionData(value);
  const typeData = captureContributionData(type);
  if (value === undefined || !isContributionConfigType(typeData)) return false;
  type = typeData;
  switch (type.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return integer(value, type.min, type.max);
    case "text":
      return text(value, type.maxBytes);
    case "enum":
      return typeof value === "string" && type.options.includes(value);
  }
}
function configField(value: unknown): value is ContributionConfigField {
  if (
    !object(value) ||
    !keys(value, ["key", "label", "type", "default"]) ||
    !isPluginHostId(value["key"]) ||
    !text(value["label"], 1024) ||
    !isContributionConfigType(value["type"]) ||
    !object(value["default"])
  )
    return false;
  const declared = value["default"];
  return declared["kind"] === "none"
    ? keys(declared, ["kind"])
    : declared["kind"] === "value" &&
        keys(declared, ["kind", "value"]) &&
        isContributionConfigValue(declared["value"], value["type"]);
}

export function fitsContributionEnvelope(input: unknown, mode: ContributionMode): boolean {
  const value = captureContributionData(input);
  const modeData = captureContributionData(mode);
  if (value === undefined || modeData === undefined) return false;
  mode = modeData as ContributionMode;
  const visit = (item: unknown, depth: number): boolean => {
    if (depth > mode.limits.nesting) return false;
    if (item === null || typeof item === "boolean") return true;
    if (typeof item === "number") return Number.isSafeInteger(item);
    if (typeof item === "string") return text(item, mode.limits.frameBytes);
    if (Array.isArray(item))
      return (
        item.length <= mode.limits.collectionEntries &&
        item.every((child) => visit(child, depth + 1))
      );
    if (!object(item)) return false;
    const entries = Object.entries(item);
    return (
      entries.length <= mode.limits.collectionEntries &&
      entries.every(([key, child]) => text(key, 256) && visit(child, depth + 1))
    );
  };
  return (
    visit(value, 0) &&
    new TextEncoder().encode(JSON.stringify(value)).length <= mode.limits.frameBytes
  );
}

function portableTree(value: Record<string, unknown>): boolean {
  const required = value["requiredInteractions"];
  if (
    !list(required, PUBLIC_INTERACTION_KINDS) ||
    !required.every(isPublicClientInteraction) ||
    !unique(required) ||
    !isPublicClientNode(value["root"])
  )
    return false;
  const actual = getPublicClientNodeInteractions(value["root"]);
  return (
    actual !== null &&
    actual.length === required.length &&
    actual.every((kind) => required.includes(kind))
  );
}

export function isContributionDescriptor(
  value: unknown,
  mode: ContributionMode,
  requireActionHandler = false,
): value is ContributionDescriptor {
  value = captureContributionData(value);
  const modeData = captureContributionData(mode);
  if (value === undefined || modeData === undefined) return false;
  mode = modeData as ContributionMode;
  if (
    !object(value) ||
    !isPluginHostId(value["contributionId"]) ||
    typeof value["kind"] !== "string" ||
    !fitsContributionEnvelope(value, mode)
  )
    return false;
  const feature = contributionFeatureForKind(value["kind"]);
  if (
    feature === undefined ||
    !mode.features.includes(feature) ||
    (features.indexOf(feature) > 1 && mode.protocol.minor !== 1)
  )
    return false;
  const exact = (...names: string[]) => keys(value, ["kind", "contributionId", ...names]);
  switch (value["kind"]) {
    case "command":
      return (
        exact(
          "name",
          "description",
          "handler",
          "placement",
          ...["icon", "aliases"].filter((name) => Object.hasOwn(value, name)),
        ) &&
        typeof value["name"] === "string" &&
        COMMAND_NAME.test(value["name"]) &&
        (value["icon"] === undefined ||
          (typeof value["icon"] === "string" && COMMAND_ICON.test(value["icon"]))) &&
        (value["aliases"] === undefined ||
          (Array.isArray(value["aliases"]) &&
            value["aliases"].length <= 8 &&
            value["aliases"].every(
              (alias) => typeof alias === "string" && COMMAND_NAME.test(alias),
            ))) &&
        text(value["description"], 1024) &&
        isPluginHostHandler(value["handler"]) &&
        placement(value["placement"], false) &&
        object(value["placement"]) &&
        value["placement"]["surface"] === "command-palette"
      );
    case "tool":
      return (
        exact(
          "description",
          "handler",
          "inputSchemaRevision",
          "outputSchemaRevision",
          "inputSchema",
          "outputSchema",
          "consent",
        ) &&
        text(value["description"], 1024) &&
        isPluginHostHandler(value["handler"]) &&
        value["inputSchemaRevision"] === value["handler"].inputContract &&
        value["outputSchemaRevision"] === value["handler"].outputContract &&
        isToolSchema(value["inputSchema"]) &&
        isToolSchema(value["outputSchema"]) &&
        object(value["consent"]) &&
        keys(value["consent"], [
          "family",
          "capability",
          ...(Object.hasOwn(value["consent"], "everyCall") ? ["everyCall"] : []),
          ...(Object.hasOwn(value["consent"], "readOnly") ? ["readOnly"] : []),
        ]) &&
        value["consent"]["family"] === "plugin" &&
        value["consent"]["capability"] === "tool.invoke" &&
        (!Object.hasOwn(value["consent"], "everyCall") || value["consent"]["everyCall"] === true) &&
        (!Object.hasOwn(value["consent"], "readOnly") || value["consent"]["readOnly"] === true)
      );
    case "notification":
      return (
        exact("severity", "fallback") &&
        oneOf(value["severity"], ["info", "warning", "error"]) &&
        fallback(value["fallback"])
      );
    case "view":
      return (
        (!(requireActionHandler || Object.hasOwn(value, "actionHandler")) ||
          (mode.protocol.major === 1 &&
            mode.protocol.minor === 1 &&
            mode.features.includes("contribution.portable.v1"))) &&
        (Object.hasOwn(value, "actionHandler")
          ? exact(
              "viewId",
              "placement",
              "requiredInteractions",
              "fallback",
              "root",
              "actionHandler",
              ...(Object.hasOwn(value, "rich") ? ["rich"] : []),
            ) &&
            (value["actionHandler"] === null || isPluginHostHandler(value["actionHandler"])) &&
            (!Array.isArray(value["requiredInteractions"]) ||
              !value["requiredInteractions"].some((kind) =>
                ["button", "choice", "input"].includes(kind),
              ) ||
              isPluginHostHandler(value["actionHandler"]))
          : !requireActionHandler &&
            exact(
              "viewId",
              "placement",
              "requiredInteractions",
              "fallback",
              "root",
              ...(Object.hasOwn(value, "rich") ? ["rich"] : []),
            )) &&
        (!Object.hasOwn(value, "rich") ||
          (mode.features.includes("contribution.portable.v1") &&
            isPublicRichView(value["rich"]))) &&
        isPluginHostId(value["viewId"]) &&
        placement(value["placement"], false) &&
        object(value["placement"]) &&
        oneOf(value["placement"]["surface"], ["session-panel", "running-work"]) &&
        fallback(value["fallback"]) &&
        portableTree(value)
      );
    case "component":
      return (
        exact("placement", "requiredInteractions", "fallback", "root") &&
        placement(value["placement"], true) &&
        fallback(value["fallback"]) &&
        portableTree(value)
      );
    case "observer":
      return (
        (Object.hasOwn(value, "includeText")
          ? exact("phase", "handler", "includeText") &&
            value["includeText"] === true &&
            value["phase"] === "message.committed"
          : exact("phase", "handler")) &&
        isPluginObserverPhase(value["phase"]) &&
        isPluginHostHandler(value["handler"])
      );
    case "transforming-hook":
      return (
        exact("phase", "handler") &&
        oneOf(value["phase"], [
          "message.before_request",
          "model.before_request",
          "tool.before_effect",
          "tool.after_result",
        ]) &&
        isPluginHostHandler(value["handler"])
      );
    case "loop":
      return (
        exact("label", "handler", "inputContract", "outputContract") &&
        text(value["label"], 1024) &&
        isPluginHostHandler(value["handler"]) &&
        value["inputContract"] === "turn.loop.input.v1" &&
        value["outputContract"] === "turn.loop.output.v1" &&
        value["handler"].inputContract === value["inputContract"] &&
        value["handler"].outputContract === value["outputContract"]
      );
    case "controller":
      return (
        exact("phase", "handler") &&
        value["phase"] === "run.before_settle" &&
        isPluginHostHandler(value["handler"])
      );
    case "session-event":
      return (
        exact("phase", "handler") &&
        isPluginObserverPhase(value["phase"]) &&
        oneOf(value["phase"], [
          "session.opened",
          "session.attached",
          "session.detached",
          "session.closed",
        ]) &&
        isPluginHostHandler(value["handler"])
      );
    case "provider":
      return (
        exact(
          "label",
          "family",
          "capabilities",
          "adapterContract",
          "prepare",
          "complete",
          "models",
        ) &&
        text(value["label"], 1024) &&
        oneOf(value["family"], [
          "responses",
          "messages",
          "generate-content",
          "chat-completions",
          "bedrock-converse",
        ]) &&
        value["adapterContract"] === "provider.normalized.v1" &&
        isPluginHostHandler(value["prepare"]) &&
        value["prepare"].inputContract === "provider.prepare.input.v1" &&
        value["prepare"].outputContract === "provider.prepare.output.v1" &&
        isPluginHostHandler(value["complete"]) &&
        value["complete"].inputContract === "provider.complete.input.v1" &&
        value["complete"].outputContract === "provider.complete.output.v1" &&
        list(value["models"], 128) &&
        value["models"].length > 0 &&
        value["models"].every(
          (model) =>
            object(model) &&
            keys(model, ["id", "label", "contextTokens", "maxOutputTokens", "efforts"]) &&
            isPluginHostId(model["id"]) &&
            text(model["label"], 1024) &&
            integer(model["contextTokens"], 1, Number.MAX_SAFE_INTEGER) &&
            integer(model["maxOutputTokens"], 1, model["contextTokens"]) &&
            list(model["efforts"], 16) &&
            model["efforts"].every((effort) => text(effort, 128)),
        ) &&
        unique(value["models"].map((model) => (object(model) ? model["id"] : undefined))) &&
        list(value["capabilities"], 5) &&
        value["capabilities"].every(
          (item) =>
            object(item) &&
            keys(item, ["name", "status"]) &&
            oneOf(item["name"], [
              "text-input",
              "text-output",
              "tool-calls",
              "streaming",
              "cancellation",
            ]) &&
            oneOf(item["status"], ["claimed", "unknown"]),
        ) &&
        unique(value["capabilities"].map((item) => (object(item) ? item["name"] : undefined)))
      );
    case "configuration":
      return (
        exact("fields") &&
        list(value["fields"], 16) &&
        value["fields"].length > 0 &&
        value["fields"].every(configField) &&
        unique(value["fields"].map((field) => field.key))
      );
    case "workflow":
      return (
        exact("label", "route") &&
        text(value["label"], 1024) &&
        value["label"].length > 0 &&
        object(value["route"]) &&
        keys(value["route"], ["kind", "registrationId", "expectedRevision"]) &&
        value["route"]["kind"] === "run-controller" &&
        isPluginHostId(value["route"]["registrationId"]) &&
        isPluginHostRevision(value["route"]["expectedRevision"])
      );
    case "reviewer":
      return (
        exact("label", "target", "adapterContract", "supportedCriteria") &&
        text(value["label"], 1024) &&
        value["label"].length > 0 &&
        value["target"] === "command-review" &&
        isPluginHostRevision(value["adapterContract"]) &&
        list(value["supportedCriteria"], 1) &&
        value["supportedCriteria"].length === 1 &&
        value["supportedCriteria"][0] === "maximum-risk"
      );
    case "layout":
      return (
        exact("placement", "style", "components", "fallback") &&
        placement(value["placement"], true) &&
        fallback(value["fallback"]) &&
        object(value["style"]) &&
        keys(value["style"], ["direction", "gap"]) &&
        oneOf(value["style"]["direction"], ["row", "column"]) &&
        integer(value["style"]["gap"], 0, 8) &&
        list(value["components"], 16) &&
        value["components"].length > 0 &&
        value["components"].every(isPluginHostId) &&
        unique(value["components"])
      );
    case "navigation":
      return (
        exact("placement", "label", "target", "fallback") &&
        placement(value["placement"], true) &&
        text(value["label"], 1024) &&
        reference(value["target"]) &&
        fallback(value["fallback"])
      );
    default:
      return false;
  }
}

export function isContributionPlacement(
  value: unknown,
  kind: ContributionDescriptor["kind"],
): value is ContributionPlacement | ContributionUIPlacement {
  value = captureContributionData(value);
  if (value === undefined) return false;
  if (kind === "command")
    return placement(value, false) && object(value) && value["surface"] === "command-palette";
  if (kind === "view")
    return (
      placement(value, false) &&
      object(value) &&
      oneOf(value["surface"], ["session-panel", "running-work"])
    );
  if (kind === "layout" || kind === "navigation" || kind === "component")
    return placement(value, true);
  return false;
}
