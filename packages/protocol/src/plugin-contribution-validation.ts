import { isToolSchema } from "./plugin-customization-contract.ts";
import { isPluginHostHandler, isPluginHostId, isPluginHostRevision } from "./plugin-host-guards.ts";
import { isPluginObserverPhase } from "./plugin-hooks-contract.ts";
import {
  getPublicClientNodeInteractions,
  isPublicClientInteraction,
  isPublicClientNode,
  isPublicRichView,
} from "./public-session-nodes.ts";
import { PUBLIC_INTERACTION_KINDS } from "./public-session-schema.ts";
import {
  type ContributionFeature,
  type ContributionMode,
  type ContributionNegotiation,
  type ContributionPlacement,
  type ContributionUIPlacement,
  type ContributionReference,
  type ContributionFallback,
  type ContributionConfigType,
  type ContributionConfigValue,
  type ContributionConfigField,
  type ContributionDescriptor,
  features,
  interactions,
} from "./plugin-contribution-contract.ts";
import {
  captureContributionData,
  object,
  COMMAND_NAME,
  COMMAND_ICON,
  keys,
  integer,
  text,
  oneOf,
  list,
  unique,
  limits,
} from "./plugin-contribution-guards.ts";

export function negotiateContributions(
  input: unknown,
  available: ContributionMode,
  peer: "client" | "plugin",
): ContributionNegotiation {
  const value = captureContributionData(input);
  const availableData = captureContributionData(available);
  if (availableData === undefined) return { status: "rejected", reason: "invalid-descriptor" };
  available = availableData;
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
          "composer-ghost",
          "composer-words",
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
  return configType(captureContributionData(value));
}
function configType(value: unknown): value is ContributionConfigType {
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
  const data = captureContributionData(value);
  const typeData = captureContributionData(type);
  return data !== undefined && configType(typeData) && configValue(data, typeData);
}
function configValue(value: unknown, type: ContributionConfigType): boolean {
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
    !configType(value["type"]) ||
    !object(value["default"])
  )
    return false;
  const type = value["type"];
  const declared = value["default"];
  return declared["kind"] === "none"
    ? keys(declared, ["kind"])
    : declared["kind"] === "value" &&
        keys(declared, ["kind", "value"]) &&
        configValue(declared["value"], type);
}

export function fitsContributionEnvelope(input: unknown, mode: ContributionMode): boolean {
  const value = captureContributionData(input);
  const modeData = captureContributionData(mode);
  return value !== undefined && modeData !== undefined && fitsCapturedEnvelope(value, modeData);
}
/** Only for a value and mode already returned by captureContributionData; reads without copying. */
export function fitsCapturedEnvelope(value: unknown, mode: ContributionMode): boolean {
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
    visit(value, 0) && Buffer.byteLength(JSON.stringify(value), "utf8") <= mode.limits.frameBytes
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
  const data = captureContributionData(value);
  const modeData = captureContributionData(mode);
  return (
    data !== undefined &&
    modeData !== undefined &&
    isCapturedDescriptor(data, modeData, requireActionHandler)
  );
}
/** Only for a value and mode already returned by captureContributionData; reads without copying. */
export function isCapturedDescriptor(
  value: unknown,
  mode: ContributionMode,
  requireActionHandler = false,
): value is ContributionDescriptor {
  if (
    !object(value) ||
    !isPluginHostId(value["contributionId"]) ||
    typeof value["kind"] !== "string" ||
    !fitsCapturedEnvelope(value, mode)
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
          ...(Object.hasOwn(value, "preview") ? ["preview"] : []),
        ) &&
        text(value["description"], 1024) &&
        isPluginHostHandler(value["handler"]) &&
        (!Object.hasOwn(value, "preview") ||
          (isPluginHostHandler(value["preview"]) && value["preview"].id !== value["handler"].id)) &&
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
              ...(Object.hasOwn(value, "pressCommand") ? ["pressCommand"] : []),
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
              ...(Object.hasOwn(value, "pressCommand") ? ["pressCommand"] : []),
            )) &&
        (!Object.hasOwn(value, "pressCommand") ||
          (typeof value["pressCommand"] === "string" &&
            COMMAND_NAME.test(value["pressCommand"]) &&
            object(value["placement"]) &&
            value["placement"]["surface"] === "running-work")) &&
        (!Object.hasOwn(value, "rich") ||
          (mode.features.includes("contribution.portable.v1") &&
            isPublicRichView(value["rich"]))) &&
        isPluginHostId(value["viewId"]) &&
        placement(value["placement"], false) &&
        object(value["placement"]) &&
        oneOf(value["placement"]["surface"], [
          "session-panel",
          "running-work",
          "composer-ghost",
          "composer-words",
        ]) &&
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
        (Object.hasOwn(value, "includeResults")
          ? exact("phase", "handler", "includeResults") &&
            value["includeResults"] === true &&
            value["phase"] === "message.before_request"
          : exact("phase", "handler")) &&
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
        oneOf(value["phase"], ["run.before_settle", "stream.watch"]) &&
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
          "session.deleted",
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
      oneOf(value["surface"], ["session-panel", "running-work", "composer-ghost", "composer-words"])
    );
  if (kind === "layout" || kind === "navigation" || kind === "component")
    return placement(value, true);
  return false;
}
