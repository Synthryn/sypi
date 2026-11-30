import {
  COMMAND_ICON,
  COMMAND_NAME,
  isContributionDescriptor,
  type ContributionDescriptor,
  type ContributionMode,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  parseControlFrame,
  MAX_CONTROL_FRAME_BYTES,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import {
  PLUGIN_GUIDED_SETUPS,
  PLUGIN_ROLES,
  PLUGIN_MENU_TARGETS,
  PLUGIN_HOST_VALUES,
  PLUGIN_RESPONSE_BYTES,
  type PluginGuidedSetup,
  type PluginHostValue,
  type PluginManifest,
  type PluginManifestChannel,
  type PluginManifestChildRole,
  type PluginManifestContributionDeclaration,
  type PluginManifestIdentity,
  type PluginManifestProvision,
  type PluginRole,
  type PluginManifestMenu,
  type PluginMenuTarget,
  type PluginSecretSetting,
} from "../../../protocol/src/schemas/plugin-manifest.ts";
import {
  parsePluginSettings,
  type PluginSettingField,
} from "../../../protocol/src/schemas/plugin-settings.ts";
import {
  projectStaticPluginImpact,
  type PluginIdentity,
  type PluginImpactManifest,
  type PluginImpactRejectionReason,
  type StaticPluginImpact,
} from "./impact.ts";

const MAX_MANIFESTS = 256;
const MAX_TOTAL_METADATA_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_LENGTH = 4_096;
const MAX_SHORT_TEXT_LENGTH = 256;
const MAX_ARRAY_ITEMS = 4_096;
const MAX_MANIFEST_BYTES = MAX_CONTROL_FRAME_BYTES;

export interface PluginManifestQualificationInput {
  /** Caller-supplied compatibility values; the reader never probes or invents a host. */
  readonly hostProtocol?: string;
  readonly platform?: string;
  readonly runtimes?: Readonly<Record<string, string>>;
}

export type PluginManifestQualification =
  | { readonly status: "matched-supplied-inputs" }
  | { readonly status: "unqualified"; readonly missing: readonly string[] };

export type PluginManifestRejectionReason =
  | PluginImpactRejectionReason
  | "unsafe-path"
  | "duplicate-manifest-file"
  | "safe-open-unavailable"
  | "unsupported-manifest-version"
  | "unsupported-host-compatibility"
  | "unsupported-platform"
  | "unsupported-runtime";

export type PluginManifestDisclosure =
  | {
      readonly status: "disclosed";
      readonly manifests: readonly PluginManifest[];
      readonly impact: StaticPluginImpact;
      readonly qualification: PluginManifestQualification;
    }
  | { readonly status: "rejected"; readonly reason: PluginManifestRejectionReason };

export interface ReadPluginManifestImpactInput {
  readonly rootDirectory: string;
  /** Relative metadata paths supplied by the caller; paths from manifests are never followed. */
  readonly manifestPaths: readonly string[];
  readonly requested: readonly PluginManifestIdentity[];
  readonly qualification?: PluginManifestQualificationInput;
}

class ManifestRejection extends Error {
  readonly reason: PluginManifestRejectionReason;

  constructor(reason: PluginManifestRejectionReason) {
    super(reason);
    this.reason = reason;
  }
}

function reject(reason: PluginManifestRejectionReason): never {
  throw new ManifestRejection(reason);
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    keys.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function text(value: unknown, maxLength = MAX_SHORT_TEXT_LENGTH): string | undefined {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maxLength ||
    value.trim() !== value
  ) {
    return undefined;
  }
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return undefined;
  }
  return value;
}

function stringArray(value: unknown, maxItems = MAX_ARRAY_ITEMS): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length > maxItems) return undefined;
  const result: string[] = [];
  for (const item of value) {
    const parsed = text(item, MAX_TEXT_LENGTH);
    if (parsed === undefined) return undefined;
    result.push(parsed);
  }
  return result;
}

function parseVersion(value: string): readonly [number, number, number] | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
  if (match === null) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger)) return undefined;
  return [major, minor, patch];
}

function validPinnedVersion(value: string): boolean {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u.exec(
      value,
    );
  return (
    match !== null &&
    parseVersion(`${match[1]}.${match[2]}.${match[3]}`) !== undefined &&
    (match[4]?.split(".") ?? []).every(
      (identifier) =>
        !/^\d+$/u.test(identifier) || identifier === "0" || !identifier.startsWith("0"),
    )
  );
}

// ponytail: accept exact/caret/x ranges only; extend when a private manifest needs more.
function supportedRange(value: string): boolean {
  return (
    parseVersion(value) !== undefined ||
    /^\^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(value) ||
    /^(?:0|[1-9]\d*)\.x$/u.test(value) ||
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.x$/u.test(value)
  );
}

export function versionSatisfies(range: string, version: string): boolean {
  const actual = parseVersion(version);
  if (actual === undefined) return false;

  const exact = parseVersion(range);
  if (exact !== undefined) return actual.every((part, index) => part === exact[index]);

  const caret = /^\^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/u.exec(range);
  if (caret !== null) {
    const minimum = parseVersion(caret[1] ?? "");
    if (minimum === undefined) return false;
    if (minimum[0] > 0) {
      return actual[0] === minimum[0] && compareVersion(actual, minimum) >= 0;
    }
    if (minimum[1] > 0) {
      return actual[0] === 0 && actual[1] === minimum[1] && compareVersion(actual, minimum) >= 0;
    }
    return actual[0] === 0 && actual[1] === 0 && actual[2] === minimum[2];
  }

  const major = /^(0|[1-9]\d*)\.x$/u.exec(range);
  if (major !== null) return actual[0] === Number(major[1]);

  const minor = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.x$/u.exec(range);
  return minor !== null && actual[0] === Number(minor[1]) && actual[1] === Number(minor[2]);
}

function compareVersion(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < 3; index++) {
    const leftPart = left[index] ?? 0;
    const rightPart = right[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

function parseIdentity(value: unknown): PluginManifestIdentity | undefined {
  const fields = object(value);
  if (!fields || !exactKeys(fields, ["origin", "id", "version", "digest"])) return undefined;
  const origin = text(fields["origin"], 2_048);
  const id = text(fields["id"]);
  const version = text(fields["version"], 128);
  const digest = text(fields["digest"], 80);
  if (
    origin === undefined ||
    id === undefined ||
    version === undefined ||
    !validPinnedVersion(version) ||
    digest === undefined ||
    !/^sha256:[a-f0-9]{64}$/u.test(digest)
  ) {
    return undefined;
  }
  return { origin, id, version, digest };
}

function parseContribution(value: unknown): PluginManifestContributionDeclaration | undefined {
  const fields = object(value);
  if (!fields) return undefined;
  const status = fields["status"];
  if (status === "unknown") {
    return exactKeys(fields, ["status"]) ? { status } : undefined;
  }
  if (status !== "measured" && status !== "estimated") return undefined;
  const amount = fields["value"];
  if (
    !exactKeys(fields, ["status", "value"]) ||
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount < 0
  ) {
    return undefined;
  }
  return { status, value: amount };
}

function parseCommand(value: unknown): PluginManifest["commands"][number] | undefined {
  const fields = object(value);
  if (!fields) return undefined;
  const optional = ["icon", "aliases"].filter((key) => Object.hasOwn(fields, key));
  if (!exactKeys(fields, ["id", "name", "description", ...optional])) return undefined;
  const id = text(fields["id"]);
  const name = text(fields["name"]);
  const description = text(fields["description"], MAX_TEXT_LENGTH);
  if (id === undefined || name === undefined || description === undefined) return undefined;
  const icon = fields["icon"];
  if (icon !== undefined && (typeof icon !== "string" || !COMMAND_ICON.test(icon)))
    return undefined;
  const aliases = fields["aliases"];
  if (
    aliases !== undefined &&
    (!Array.isArray(aliases) ||
      aliases.length > 8 ||
      !aliases.every((alias) => typeof alias === "string" && COMMAND_NAME.test(alias)))
  )
    return undefined;
  return {
    id,
    name,
    description,
    ...(icon === undefined ? {} : { icon }),
    ...(aliases === undefined ? {} : { aliases: aliases as string[] }),
  };
}

function commandArray(value: unknown): PluginManifest["commands"] | undefined {
  if (!Array.isArray(value) || value.length > MAX_ARRAY_ITEMS) return undefined;
  const result: PluginManifest["commands"][number][] = [];
  for (const item of value) {
    const parsed = parseCommand(item);
    if (parsed === undefined) return undefined;
    result.push(parsed);
  }
  // An alias is a slash name too: it may not repeat a name or alias of this package.
  const names = new Set(result.map((command) => command.name));
  for (const alias of result.flatMap((command) => command.aliases ?? [])) {
    if (names.has(alias)) return undefined;
    names.add(alias);
  }
  return result;
}

function parseHook(value: unknown): PluginManifest["hooks"][number] | undefined {
  const fields = object(value);
  const withText = fields !== undefined && Object.hasOwn(fields, "includeText");
  if (
    !fields ||
    !exactKeys(fields, withText ? ["event", "activation", "includeText"] : ["event", "activation"])
  )
    return undefined;
  const event = text(fields["event"]);
  const activation = text(fields["activation"]);
  if (event === undefined || activation === undefined) return undefined;
  if (!withText) return { event, activation };
  // Only a message.committed hook may ask for the text.
  return fields["includeText"] === true && event === "message.committed"
    ? { event, activation, includeText: true }
    : undefined;
}

function hookArray(value: unknown): PluginManifest["hooks"] | undefined {
  if (!Array.isArray(value) || value.length > MAX_ARRAY_ITEMS) return undefined;
  const result: PluginManifest["hooks"][number][] = [];
  for (const item of value) {
    const parsed = parseHook(item);
    if (parsed === undefined) return undefined;
    result.push(parsed);
  }
  return result;
}

function parseRuntime(value: unknown): PluginManifest["runtimes"][number] | undefined {
  const fields = object(value);
  if (!fields || !exactKeys(fields, ["kind", "range", "managed"])) return undefined;
  const kind = text(fields["kind"]);
  const range = text(fields["range"], 128);
  const managed = fields["managed"];
  if (
    kind === undefined ||
    range === undefined ||
    !supportedRange(range) ||
    typeof managed !== "boolean"
  ) {
    return undefined;
  }
  return { kind, range, managed };
}

function runtimeArray(value: unknown): PluginManifest["runtimes"] | undefined {
  if (!Array.isArray(value) || value.length > 64) return undefined;
  const result: PluginManifest["runtimes"][number][] = [];
  for (const item of value) {
    const parsed = parseRuntime(item);
    if (parsed === undefined) return undefined;
    result.push(parsed);
  }
  return result;
}

function parseConditionalPrompt(
  value: unknown,
): PluginManifest["impact"]["conditionalPrompt"] | undefined {
  if (!Array.isArray(value) || value.length > 256) return undefined;
  const result: PluginManifest["impact"]["conditionalPrompt"][number][] = [];
  for (const item of value) {
    const fields = object(item);
    if (!fields || !exactKeys(fields, ["trigger", "measurement"])) return undefined;
    const trigger = text(fields["trigger"], MAX_TEXT_LENGTH);
    const measurement = text(fields["measurement"], MAX_TEXT_LENGTH);
    if (trigger === undefined || measurement === undefined) return undefined;
    result.push({ trigger, measurement });
  }
  return result;
}

const manifestContributionMode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: [
    "contribution.registry.v1",
    "contribution.portable.v1",
    "contribution.hooks.v1",
    "contribution.metadata.v1",
    "contribution.ui-composition.v1",
  ],
  interactions: [
    "text",
    "group",
    "input",
    "button",
    "choice",
    "diff",
    "table",
    "code",
    "image",
    "progress",
    "badges",
  ],
  limits: { frameBytes: MAX_MANIFEST_BYTES, nesting: 32, collectionEntries: 4096, queueEvents: 32 },
};
function descriptorArray<K extends ContributionDescriptor["kind"]>(
  value: unknown,
  kind: K,
): readonly Extract<ContributionDescriptor, { kind: K }>[] | undefined {
  if (
    !Array.isArray(value) ||
    value.length > 128 ||
    !value.every(
      (item) => isContributionDescriptor(item, manifestContributionMode) && item.kind === kind,
    ) ||
    new Set(value.map((item: ContributionDescriptor) => item.contributionId)).size !== value.length
  )
    return undefined;
  return value as Extract<ContributionDescriptor, { kind: K }>[];
}

const MAX_CHILD_ROLES = 16;
const MAX_CHILD_ROLE_INSTRUCTIONS = 2_048;

/** Strict, bounded suggestions; each role serves only contributions the manifest declares. */
function parseChildRoles(
  value: unknown,
  contributionIds: ReadonlySet<string>,
): PluginManifestChildRole[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_CHILD_ROLES) return undefined;
  const result: PluginManifestChildRole[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const role = object(item);
    if (!role || !exactKeys(role, ["roleId", "label", "instructions", "tools", "contributionIds"]))
      return undefined;
    const roleId = text(role["roleId"]);
    const label = text(role["label"]);
    const instructions = text(role["instructions"], MAX_CHILD_ROLE_INSTRUCTIONS);
    const tools = stringArray(role["tools"], 2);
    const ids = stringArray(role["contributionIds"], 8);
    if (
      roleId === undefined ||
      label === undefined ||
      instructions === undefined ||
      !tools ||
      !ids ||
      ids.length === 0 ||
      new Set(tools).size !== tools.length ||
      !tools.every((tool): tool is "read" | "todo" => tool === "read" || tool === "todo") ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => contributionIds.has(id))
    )
      return undefined;
    for (const id of ids) {
      const key = JSON.stringify([roleId, id]);
      if (seen.has(key)) return undefined;
      seen.add(key);
    }
    result.push({ roleId, label, instructions, tools, contributionIds: ids });
  }
  return result;
}

function parseManifest(value: ControlValue): PluginManifest {
  const fields = object(value);
  const rootKeys = [
    "manifestVersion",
    "identity",
    "hostProtocol",
    "platforms",
    "dependencies",
    "entry",
    "runtimes",
    "commands",
    "tools",
    "hooks",
    "ui",
    "state",
    "requestedCapabilities",
    "impact",
  ] as const;
  const keys = [
    ...rootKeys,
    ...[
      "permissionMode",
      "loops",
      "providers",
      "childRoles",
      "hostValues",
      "guidedSetup",
      "provides",
      "secretSettings",
      "channels",
      "settings",
      "maxResponseBytes",
      "displayName",
      "toolTitles",
      "menus",
    ].filter((key) => fields && Object.hasOwn(fields, key)),
  ];
  if (!fields || !exactKeys(fields, keys)) reject("invalid-metadata");
  if (fields["manifestVersion"] !== 1) reject("unsupported-manifest-version");

  const identity = parseIdentity(fields["identity"]);
  const hostProtocol = text(fields["hostProtocol"], 128);
  const platforms = stringArray(fields["platforms"], 64);
  const rawDependencies = fields["dependencies"];
  const rawEntry = object(fields["entry"]);
  const runtimes = runtimeArray(fields["runtimes"]);
  const commands = commandArray(fields["commands"]);
  const tools = descriptorArray(fields["tools"], "tool");
  const loops = descriptorArray(fields["loops"] ?? [], "loop");
  const childRoles = parseChildRoles(
    fields["childRoles"] ?? [],
    new Set([
      ...(commands?.map((command) => command.id) ?? []),
      ...(tools?.map((tool) => tool.contributionId) ?? []),
    ]),
  );
  const providers = descriptorArray(fields["providers"] ?? [], "provider");
  const hooks = hookArray(fields["hooks"]);
  const ui = object(fields["ui"]);
  const state = object(fields["state"]);
  const requestedCapabilities = stringArray(fields["requestedCapabilities"], 256);
  const impact = object(fields["impact"]);

  if (
    identity === undefined ||
    hostProtocol === undefined ||
    !supportedRange(hostProtocol) ||
    platforms === undefined ||
    platforms.length === 0 ||
    !Array.isArray(rawDependencies) ||
    rawDependencies.length > 1_024 ||
    !rawEntry ||
    runtimes === undefined ||
    commands === undefined ||
    tools === undefined ||
    loops === undefined ||
    childRoles === undefined ||
    providers === undefined ||
    hooks === undefined ||
    !ui ||
    !state ||
    requestedCapabilities === undefined ||
    !impact
  ) {
    reject("invalid-metadata");
  }

  const dependencies: PluginManifestIdentity[] = [];
  for (const dependency of rawDependencies) {
    const parsed = parseIdentity(dependency);
    if (parsed === undefined) reject("invalid-metadata");
    dependencies.push(parsed);
  }

  let entry: PluginManifest["entry"];
  if (rawEntry["kind"] === "declarative" && exactKeys(rawEntry, ["kind"])) {
    entry = { kind: "declarative" };
  } else if (rawEntry["kind"] === "process" && exactKeys(rawEntry, ["kind", "command", "args"])) {
    const command = text(rawEntry["command"], 1_024);
    const args = stringArray(rawEntry["args"], 256);
    if (command === undefined || args === undefined) reject("invalid-metadata");
    entry = { kind: "process", command, args };
  } else {
    reject("invalid-metadata");
  }

  const hostValues = fields["hostValues"] ?? [];
  if (
    !Array.isArray(hostValues) ||
    new Set(hostValues).size !== hostValues.length ||
    !hostValues.every(isHostValue)
  )
    reject("invalid-metadata");

  const secretSettings =
    fields["secretSettings"] === undefined
      ? undefined
      : parseSecretSettings(fields["secretSettings"]);
  if (fields["secretSettings"] !== undefined && secretSettings === undefined)
    reject("invalid-metadata");

  const settings =
    fields["settings"] === undefined ? undefined : parsePluginSettings(fields["settings"]);
  if (fields["settings"] !== undefined && settings === undefined) reject("invalid-metadata");

  const channels =
    fields["channels"] === undefined
      ? undefined
      : parseChannels(fields["channels"], settings, requestedCapabilities);
  if (fields["channels"] !== undefined && channels === undefined) reject("invalid-metadata");

  const displayName =
    fields["displayName"] === undefined ? undefined : text(fields["displayName"], 64);
  const toolTitles = parseToolTitles(
    fields["toolTitles"],
    new Set(tools.map((tool) => tool.contributionId)),
  );
  if (
    (fields["displayName"] !== undefined && displayName === undefined) ||
    toolTitles === undefined
  )
    reject("invalid-metadata");

  const menus = parseMenus(fields["menus"], new Set(commands.map((command) => command.name)));
  if (menus === undefined) reject("invalid-metadata");

  const provides = parseProvides(
    fields["provides"],
    new Set(commands.map((command) => command.name)),
  );
  if (provides === undefined) reject("invalid-metadata");

  const guidedSetup = fields["guidedSetup"];
  if (guidedSetup !== undefined && !PLUGIN_GUIDED_SETUPS.some((known) => known === guidedSetup))
    reject("invalid-metadata");

  const maxResponseBytes = fields["maxResponseBytes"];
  if (
    maxResponseBytes !== undefined &&
    (typeof maxResponseBytes !== "number" ||
      !Number.isSafeInteger(maxResponseBytes) ||
      maxResponseBytes < PLUGIN_RESPONSE_BYTES.min ||
      maxResponseBytes > PLUGIN_RESPONSE_BYTES.max)
  )
    reject("invalid-metadata");

  const permissionMode = fields["permissionMode"];
  if (
    (permissionMode !== undefined && permissionMode !== "inherit-profile") ||
    (permissionMode === "inherit-profile" && requestedCapabilities.length !== 0) ||
    new Set(requestedCapabilities).size !== requestedCapabilities.length
  )
    reject("invalid-metadata");

  if (
    !exactKeys(ui, [
      "portable",
      "surfaces",
      ...(Object.hasOwn(ui, "richRenderers") ? ["richRenderers"] : []),
      ...(Object.hasOwn(ui, "layouts") ? ["layouts"] : []),
    ]) ||
    typeof ui["portable"] !== "boolean" ||
    !exactKeys(state, [
      "schema",
      "concurrentGenerationWrites",
      ...(Object.hasOwn(state, "migrateFrom") ? ["migrateFrom", "migration"] : []),
    ]) ||
    typeof state["schema"] !== "number" ||
    !Number.isSafeInteger(state["schema"]) ||
    state["schema"] < 0 ||
    typeof state["concurrentGenerationWrites"] !== "boolean" ||
    !exactKeys(impact, [
      "staticPrompt",
      "conditionalPrompt",
      "modelCalls",
      "contextBytes",
      "tokens",
    ])
  ) {
    reject("invalid-metadata");
  }
  let migration: Extract<PluginManifest["entry"], { kind: "process" }> | undefined;
  let migrateFrom: number[] | undefined;
  if (Object.hasOwn(state, "migrateFrom")) {
    const sources = state["migrateFrom"];
    const handler = object(state["migration"]);
    const command = handler && text(handler["command"], 1_024);
    const args = handler && stringArray(handler["args"], 256);
    if (
      entry.kind !== "process" ||
      !Array.isArray(sources) ||
      sources.length === 0 ||
      sources.length > MAX_ARRAY_ITEMS ||
      sources.some(
        (schema) => !Number.isSafeInteger(schema) || schema < 0 || schema === state["schema"],
      ) ||
      new Set(sources).size !== sources.length ||
      !handler ||
      !exactKeys(handler, ["kind", "command", "args"]) ||
      handler["kind"] !== "process" ||
      command === undefined ||
      args === undefined
    )
      reject("invalid-metadata");
    migrateFrom = sources as number[];
    migration = { kind: "process", command, args };
  }

  const surfaces = stringArray(ui["surfaces"], 256);
  const richRenderers =
    ui["richRenderers"] === undefined ? undefined : stringArray(ui["richRenderers"], 1);
  if (
    Object.hasOwn(ui, "richRenderers") &&
    (!richRenderers ||
      richRenderers.some((kind) => kind !== "table") ||
      (richRenderers.length !== 0 && !ui["portable"]))
  )
    reject("invalid-metadata");
  const layouts = descriptorArray(ui["layouts"] ?? [], "layout");
  const staticPrompt = stringArray(impact["staticPrompt"], 256);
  const conditionalPrompt = parseConditionalPrompt(impact["conditionalPrompt"]);
  const modelCalls = object(impact["modelCalls"]);
  const beforeInvocation = modelCalls && text(modelCalls["beforeInvocation"]);
  const afterInvocation = modelCalls && text(modelCalls["afterInvocation"]);
  const contextBytes = parseContribution(impact["contextBytes"]);
  const tokens = parseContribution(impact["tokens"]);
  if (
    surfaces === undefined ||
    layouts === undefined ||
    staticPrompt === undefined ||
    conditionalPrompt === undefined ||
    !modelCalls ||
    !exactKeys(modelCalls, ["beforeInvocation", "afterInvocation"]) ||
    beforeInvocation === undefined ||
    afterInvocation === undefined ||
    contextBytes === undefined ||
    tokens === undefined
  ) {
    reject("invalid-metadata");
  }

  return {
    manifestVersion: 1,
    identity,
    hostProtocol,
    platforms,
    dependencies,
    entry,
    runtimes,
    commands,
    tools,
    ...(Object.hasOwn(fields, "loops") ? { loops } : {}),
    ...(Object.hasOwn(fields, "childRoles") ? { childRoles } : {}),
    ...(Object.hasOwn(fields, "providers") ? { providers } : {}),
    hooks,
    ui: {
      portable: ui["portable"],
      surfaces,
      ...(richRenderers ? { richRenderers: richRenderers as readonly "table"[] } : {}),
      ...(Object.hasOwn(ui, "layouts") ? { layouts } : {}),
    },
    state: {
      schema: state["schema"],
      concurrentGenerationWrites: state["concurrentGenerationWrites"],
      ...(migrateFrom && migration ? { migrateFrom, migration } : {}),
    },
    requestedCapabilities,
    ...(Object.hasOwn(fields, "hostValues") ? { hostValues: hostValues.filter(isHostValue) } : {}),
    ...(guidedSetup === undefined ? {} : { guidedSetup: guidedSetup as PluginGuidedSetup }),
    ...(secretSettings === undefined ? {} : { secretSettings }),
    ...(settings === undefined ? {} : { settings }),
    ...(channels === undefined ? {} : { channels }),
    ...(maxResponseBytes === undefined ? {} : { maxResponseBytes: maxResponseBytes as number }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(Object.hasOwn(fields, "toolTitles") ? { toolTitles } : {}),
    ...(Object.hasOwn(fields, "menus") ? { menus } : {}),
    ...(Object.hasOwn(fields, "provides") ? { provides } : {}),
    ...(permissionMode === "inherit-profile" ? { permissionMode } : {}),
    impact: {
      staticPrompt,
      conditionalPrompt,
      modelCalls: { beforeInvocation, afterInvocation },
      contextBytes,
      tokens,
    },
  };
}

/** Up to 16 secret settings with unique ids (`[a-z][a-z0-9-]{0,63}`), a label and whether they are keyed. */
function parseSecretSettings(value: unknown): readonly PluginSecretSetting[] | undefined {
  if (!Array.isArray(value) || value.length > 16) return undefined;
  const parsed: PluginSecretSetting[] = [];
  for (const item of value) {
    const fields = object(item);
    if (!fields || !exactKeys(fields, ["id", "label", "keyed"])) return undefined;
    const { id, label, keyed } = fields;
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9-]{0,63}$/u.test(id) ||
      text(label, 64) === undefined ||
      typeof keyed !== "boolean" ||
      parsed.some((known) => known.id === id)
    )
      return undefined;
    parsed.push({ id, label: label as string, keyed });
  }
  return parsed;
}

const CHANNEL_HOST = /^(\*\.)?[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/u;

/**
 * Up to 4 channels with unique ids, hosts the connection may reach, and the two text settings
 * (`<id>Senders`, `<id>Approvers`) that say who may talk to it; needs the `channel` capability.
 */
function parseChannels(
  value: unknown,
  settings: readonly PluginSettingField[] | undefined,
  capabilities: readonly string[],
): readonly PluginManifestChannel[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 4) return undefined;
  if (!capabilities.includes("channel")) return undefined;
  const parsed: PluginManifestChannel[] = [];
  for (const item of value) {
    const fields = object(item);
    if (!fields || !exactKeys(fields, ["id", "label", "hosts"])) return undefined;
    const { id, label, hosts } = fields;
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9]{0,31}$/u.test(id) ||
      text(label, 64) === undefined ||
      !Array.isArray(hosts) ||
      hosts.length === 0 ||
      hosts.length > 8 ||
      !hosts.every((host) => typeof host === "string" && CHANNEL_HOST.test(host)) ||
      new Set(hosts).size !== hosts.length ||
      parsed.some((known) => known.id === id)
    )
      return undefined;
    for (const name of [`${id}Senders`, `${id}Approvers`])
      if (!settings?.some((field) => field.id === name && field.kind === "text")) return undefined;
    parsed.push({ id, label: label as string, hosts: hosts as string[] });
  }
  return parsed;
}

/** Up to 16 context menu items with unique ids, a closed target kind, a label and one of the package's own command names. */
function parseMenus(
  value: unknown,
  commandNames: ReadonlySet<string>,
): readonly PluginManifestMenu[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) return undefined;
  const parsed: PluginManifestMenu[] = [];
  for (const item of value) {
    const fields = object(item);
    if (!fields) return undefined;
    const { prefill, ...required } = fields;
    if (!exactKeys(required, ["id", "target", "label", "command"])) return undefined;
    if (Object.hasOwn(fields, "prefill") && text(prefill, 128) === undefined) return undefined;
    const { id, target, label, command } = required;
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9-]{0,63}$/u.test(id) ||
      !PLUGIN_MENU_TARGETS.some((known) => known === target) ||
      text(label, 64) === undefined ||
      typeof command !== "string" ||
      !commandNames.has(command) ||
      parsed.some((known) => known.id === id)
    )
      return undefined;
    parsed.push({
      id,
      target: target as PluginMenuTarget,
      label: label as string,
      command,
      ...(typeof prefill === "string" ? { prefill } : {}),
    });
  }
  return parsed;
}

/** Up to 16 roles, each filled once, by one of the package's own command names. */
function parseProvides(
  value: unknown,
  commandNames: ReadonlySet<string>,
): readonly PluginManifestProvision[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) return undefined;
  const parsed: PluginManifestProvision[] = [];
  for (const item of value) {
    const fields = object(item);
    if (!fields || !exactKeys(fields, ["role", "command"])) return undefined;
    const { role, command } = fields;
    if (
      !PLUGIN_ROLES.some((known) => known === role) ||
      typeof command !== "string" ||
      !commandNames.has(command) ||
      parsed.some((known) => known.role === role)
    )
      return undefined;
    parsed.push({ role: role as PluginRole, command });
  }
  return parsed;
}

/** Human titles by tool id; absent is none, and a title for a tool the package does not declare is refused. */
function parseToolTitles(
  value: unknown,
  toolIds: ReadonlySet<string>,
): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return {};
  const fields = object(value);
  if (!fields) return undefined;
  const titles: Record<string, string> = {};
  for (const [id, title] of Object.entries(fields)) {
    const parsed = text(title, 64);
    if (!toolIds.has(id) || parsed === undefined) return undefined;
    titles[id] = parsed;
  }
  return titles;
}

function isHostValue(value: unknown): value is PluginHostValue {
  return PLUGIN_HOST_VALUES.some((known) => known === value);
}

function pluginIdentity(identity: PluginManifestIdentity): PluginIdentity {
  return {
    namespace: identity.origin,
    id: identity.id,
    version: identity.version,
    digest: identity.digest,
  };
}

function impactManifest(manifest: PluginManifest): PluginImpactManifest {
  return {
    identity: pluginIdentity(manifest.identity),
    dependencies: manifest.dependencies.map(pluginIdentity),
    commands: manifest.commands.map(({ id }) => id),
    contextBytes: impactContribution(manifest.impact.contextBytes),
    tokens: impactContribution(manifest.impact.tokens),
  };
}

function impactContribution(
  declaration: PluginManifestContributionDeclaration,
): PluginImpactManifest["contextBytes"] {
  // Untrusted metadata cannot establish that a contribution was measured.
  return declaration.status === "measured"
    ? { status: "estimated", value: declaration.value }
    : declaration;
}

function within(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return (
    pathFromRoot === "" ||
    (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot))
  );
}

function safeRelativePath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 1_024 ||
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[A-Za-z]:/u.test(value) ||
    value.includes("\0")
  ) {
    return false;
  }
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

interface ManifestPathComponent {
  readonly path: string;
  readonly device: bigint;
  readonly inode: bigint;
  readonly kind: "directory" | "file";
}

interface ManifestRootIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

async function manifestPathComponents(
  root: string,
  target: string,
  rootIdentity: ManifestRootIdentity,
): Promise<readonly ManifestPathComponent[]> {
  if (!within(root, target) || target === root) reject("unsafe-path");
  const parts = relative(root, target).split(sep);
  const rootInfo = await lstat(root, { bigint: true });
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    rootInfo.dev !== rootIdentity.device ||
    rootInfo.ino !== rootIdentity.inode
  ) {
    reject("unsafe-path");
  }
  const components: ManifestPathComponent[] = [
    { path: root, device: rootInfo.dev, inode: rootInfo.ino, kind: "directory" },
  ];
  let current = root;

  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current, { bigint: true });
    const final = index === parts.length - 1;
    if (info.isSymbolicLink() || (final ? !info.isFile() : !info.isDirectory())) {
      reject("unsafe-path");
    }
    components.push({
      path: current,
      device: info.dev,
      inode: info.ino,
      kind: final ? "file" : "directory",
    });
  }
  return components;
}

function samePathComponents(
  left: readonly ManifestPathComponent[],
  right: readonly ManifestPathComponent[],
): boolean {
  return (
    left.length === right.length &&
    left.every((component, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        component.path === other.path &&
        component.device === other.device &&
        component.inode === other.inode &&
        component.kind === other.kind
      );
    })
  );
}

function metadataOpenFlags(): number {
  const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants;
  if (
    O_NOFOLLOW === undefined ||
    O_NOFOLLOW === 0 ||
    O_NONBLOCK === undefined ||
    O_NONBLOCK === 0
  ) {
    reject("safe-open-unavailable");
  }
  return O_RDONLY | O_NOFOLLOW | O_NONBLOCK;
}

async function readBoundedManifest(
  root: string,
  path: string,
  rootIdentity: ManifestRootIdentity,
): Promise<Uint8Array> {
  const components = await manifestPathComponents(root, path, rootIdentity);
  const expectedFile = components.at(-1);
  if (expectedFile === undefined || expectedFile.kind !== "file") reject("unsafe-path");

  let file: FileHandle;
  try {
    file = await open(path, metadataOpenFlags());
  } catch (error) {
    const code = object(error)?.["code"];
    if (code === "ELOOP") reject("unsafe-path");
    if (code === "EINVAL" || code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "ENOSYS") {
      reject("safe-open-unavailable");
    }
    throw error;
  }
  try {
    const before = await file.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.dev !== expectedFile.device ||
      before.ino !== expectedFile.inode
    ) {
      reject("unsafe-path");
    }
    const checkedAgain = await manifestPathComponents(root, path, rootIdentity);
    if (!samePathComponents(components, checkedAgain)) reject("unsafe-path");
    if (before.size > BigInt(MAX_MANIFEST_BYTES)) reject("limit-exceeded");

    // One spare byte detects growth; sizing from the stat avoids a megabyte buffer per manifest.
    const buffer = new Uint8Array(Number(before.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs
    ) {
      reject("invalid-metadata");
    }
    if (length > MAX_MANIFEST_BYTES || BigInt(length) !== before.size) reject("limit-exceeded");
    return buffer.slice(0, length);
  } finally {
    await file.close();
  }
}

function controlFrame(bytes: Uint8Array): Uint8Array {
  if (bytes.length > MAX_CONTROL_FRAME_BYTES) reject("limit-exceeded");
  if (bytes.at(-1) === 0x0a) return bytes;
  if (bytes.length === MAX_CONTROL_FRAME_BYTES) reject("limit-exceeded");
  const frame = new Uint8Array(bytes.length + 1);
  frame.set(bytes);
  frame[bytes.length] = 0x0a;
  return frame;
}

async function readManifests(
  input: ReadPluginManifestImpactInput,
): Promise<readonly PluginManifest[]> {
  if (
    typeof input.rootDirectory !== "string" ||
    input.rootDirectory.length === 0 ||
    !Array.isArray(input.manifestPaths) ||
    input.manifestPaths.length > MAX_MANIFESTS
  ) {
    reject("invalid-metadata");
  }

  const root = await realpath(input.rootDirectory);
  const rootInfo = await lstat(root, { bigint: true });
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) reject("invalid-metadata");
  const rootIdentity = { device: rootInfo.dev, inode: rootInfo.ino };

  const paths: string[] = [];
  const uniquePaths = new Set<string>();
  for (const manifestPath of input.manifestPaths) {
    if (!safeRelativePath(manifestPath)) reject("unsafe-path");
    const target = resolve(root, ...manifestPath.split("/"));
    if (!within(root, target)) reject("unsafe-path");
    if (uniquePaths.has(target)) reject("duplicate-manifest-file");
    uniquePaths.add(target);
    paths.push(target);
  }

  let totalBytes = 0;
  const manifests: PluginManifest[] = [];
  // Reads overlap (at most MAX_MANIFESTS), but results are consumed in order so the first
  // failing manifest still decides the rejection reason.
  const reads = paths.map((path) => readBoundedManifest(root, path, rootIdentity));
  for (const read of reads) read.catch(() => undefined);
  for (const read of reads) {
    const bytes = await read;
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_METADATA_BYTES) reject("limit-exceeded");
    manifests.push(parseCachedManifest(bytes));
  }
  return manifests;
}

// Parsed manifests keyed by exact content digest: bytes are always re-read and re-checked, so an
// edited, replaced or removed package can never be served a stale parse. Bounded, no timers.
const PARSED_CACHE_LIMIT = MAX_MANIFESTS * 2;
const parsedManifests = new Map<string, PluginManifest>();
// Deep-frozen cache products only; their validated form is derived once and reused by the graph check.
const sealedManifests = new WeakMap<object, { bytes: number; validated?: PluginManifest }>();

/** The validated manifest in `bytes`; throws a manifest rejection when it is not one. */
export function parseCachedManifest(bytes: Uint8Array): PluginManifest {
  const digest = createHash("sha256").update(bytes).digest("hex");
  const cached = parsedManifests.get(digest);
  if (cached) {
    parsedManifests.delete(digest);
    parsedManifests.set(digest, cached);
    return cached;
  }
  let value: ControlValue;
  try {
    value = parseControlFrame(controlFrame(bytes)).value;
  } catch {
    reject("invalid-metadata");
  }
  const manifest = immutable(parseManifest(value));
  sealedManifests.set(manifest, { bytes: Buffer.byteLength(JSON.stringify(manifest)) });
  parsedManifests.set(digest, manifest);
  if (parsedManifests.size > PARSED_CACHE_LIMIT) {
    const oldest = parsedManifests.keys().next().value;
    if (oldest !== undefined) parsedManifests.delete(oldest);
  }
  return manifest;
}

function qualificationInput(value: unknown): PluginManifestQualificationInput | undefined {
  const fields = object(value);
  if (!fields) return undefined;
  const allowed = ["hostProtocol", "platform", "runtimes"];
  if (Object.keys(fields).some((key) => !allowed.includes(key))) return undefined;

  const hostProtocol = fields["hostProtocol"];
  const platform = fields["platform"];
  const runtimes = fields["runtimes"];
  const parsedHostProtocol = hostProtocol === undefined ? undefined : text(hostProtocol, 128);
  const parsedPlatform = platform === undefined ? undefined : text(platform);
  if (hostProtocol !== undefined && parsedHostProtocol === undefined) return undefined;
  if (platform !== undefined && parsedPlatform === undefined) return undefined;
  let parsedRuntimes: Readonly<Record<string, string>> | undefined;
  if (runtimes !== undefined) {
    const runtimeValues = object(runtimes);
    if (!runtimeValues || Object.keys(runtimeValues).length > 64) return undefined;
    const entries: [string, string][] = [];
    for (const [kind, version] of Object.entries(runtimeValues)) {
      const parsedKind = text(kind);
      const parsedVersion = text(version, 128);
      if (parsedKind === undefined || parsedVersion === undefined) return undefined;
      entries.push([parsedKind, parsedVersion]);
    }
    parsedRuntimes = Object.fromEntries(entries);
  }
  return {
    ...(parsedHostProtocol === undefined ? {} : { hostProtocol: parsedHostProtocol }),
    ...(parsedPlatform === undefined ? {} : { platform: parsedPlatform }),
    ...(parsedRuntimes === undefined ? {} : { runtimes: parsedRuntimes }),
  };
}

function qualify(
  manifests: readonly PluginManifest[],
  input: PluginManifestQualificationInput | undefined,
): PluginManifestQualification {
  const missing = new Set<string>();
  for (const manifest of manifests) {
    if (input?.hostProtocol === undefined) missing.add("hostProtocol");
    else if (!versionSatisfies(manifest.hostProtocol, input.hostProtocol)) {
      reject("unsupported-host-compatibility");
    }

    if (input?.platform === undefined) missing.add("platform");
    else if (!manifest.platforms.includes(input.platform)) reject("unsupported-platform");

    for (const runtime of manifest.runtimes) {
      const version =
        input?.runtimes !== undefined && Object.hasOwn(input.runtimes, runtime.kind)
          ? input.runtimes[runtime.kind]
          : undefined;
      if (version === undefined) missing.add(`runtime:${runtime.kind}`);
      else if (!versionSatisfies(runtime.range, version)) reject("unsupported-runtime");
    }
  }

  const missingFields = [...missing].toSorted();
  return missingFields.length === 0
    ? { status: "matched-supplied-inputs" }
    : { status: "unqualified", missing: missingFields };
}

function immutable<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

/** Read declarative metadata and disclose impact only; nothing is authorized or executed. */
export async function readPluginManifestImpact(
  input: ReadPluginManifestImpactInput,
): Promise<PluginManifestDisclosure> {
  try {
    if (input === null || typeof input !== "object") reject("invalid-metadata");
    const qualification =
      input.qualification === undefined ? undefined : qualificationInput(input.qualification);
    if (input.qualification !== undefined && qualification === undefined) {
      reject("invalid-metadata");
    }
    const manifests = await readManifests(input);
    return validatePluginManifestGraph(manifests, input.requested, qualification);
  } catch (error) {
    return {
      status: "rejected",
      reason: error instanceof ManifestRejection ? error.reason : "invalid-metadata",
    };
  }
}

/** Validate a reviewed graph without reading or executing package code. */
export function validatePluginManifestGraph(
  values: readonly PluginManifest[],
  requestedValues: readonly PluginManifestIdentity[],
  qualification?: PluginManifestQualificationInput,
): PluginManifestDisclosure {
  try {
    if (
      !Array.isArray(values) ||
      values.length > MAX_MANIFESTS ||
      !Array.isArray(requestedValues) ||
      requestedValues.length > MAX_MANIFESTS
    )
      reject("invalid-metadata");
    const qualifiedInput =
      qualification === undefined ? undefined : qualificationInput(qualification);
    if (qualification !== undefined && qualifiedInput === undefined) reject("invalid-metadata");
    let totalBytes = 0;
    const manifests = values.map((value) => {
      const sealed =
        typeof value === "object" && value !== null ? sealedManifests.get(value) : undefined;
      if (sealed) {
        totalBytes += sealed.bytes;
        if (totalBytes > MAX_TOTAL_METADATA_BYTES) reject("limit-exceeded");
        return (sealed.validated ??= parseManifest(
          parseControlFrame(controlFrame(Buffer.from(JSON.stringify(value)))).value,
        ));
      }
      const bytes = Buffer.from(JSON.stringify(value));
      totalBytes += bytes.length;
      if (totalBytes > MAX_TOTAL_METADATA_BYTES) reject("limit-exceeded");
      return parseManifest(parseControlFrame(controlFrame(bytes)).value);
    });
    const requested = requestedValues.map((value) => {
      const identity = parseIdentity(value);
      if (!identity) reject("invalid-metadata");
      return identity;
    });
    const projection = projectStaticPluginImpact({
      manifests: manifests.map(impactManifest),
      requested: requested.map(pluginIdentity),
    });
    if (projection.status === "rejected") return projection;
    const closure = projection.impact.plugins.map((plugin) => {
      const manifest = manifests.find(
        (candidate) =>
          candidate.identity.origin === plugin.identity.namespace &&
          candidate.identity.id === plugin.identity.id,
      );
      if (!manifest) reject("invalid-metadata");
      return manifest;
    });
    return immutable({
      status: "disclosed",
      manifests: closure,
      impact: projection.impact,
      qualification: qualify(closure, qualifiedInput),
    });
  } catch (error) {
    return {
      status: "rejected",
      reason: error instanceof ManifestRejection ? error.reason : "invalid-metadata",
    };
  }
}
