import { showHidden } from "../redaction/hidden-text.ts";
import {
  type PluginManifestIdentity,
  type PluginManifestContributionDeclaration,
  type PluginManifest,
  type PluginManifestChildRole,
  type PluginSecretSetting,
  type PluginManifestChannel,
  type PluginManifestMenu,
  PLUGIN_MENU_TARGETS,
  type PluginMenuTarget,
  type PluginManifestProvision,
  PLUGIN_ROLES,
  type PluginRole,
  type PluginHostValue,
  PLUGIN_HOST_VALUES,
  PLUGIN_MACHINE_USE_KEYS,
  type PluginMachineUse,
} from "../../../protocol/src/schemas/plugin-manifest.ts";
import {
  object,
  exactKeys,
  text,
  validPinnedVersion,
  MAX_TEXT_LENGTH,
  MAX_ARRAY_ITEMS,
  supportedRange,
  MAX_MANIFEST_BYTES,
  stringArray,
  reject,
  required,
} from "./manifest-values.ts";
import { COMMAND_ICON, COMMAND_NAME } from "../../../protocol/src/plugin-contribution-guards.ts";
import {
  type ContributionMode,
  type ContributionDescriptor,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import { isContributionDescriptor } from "../../../protocol/src/plugin-contribution-validation.ts";
import type { PluginSettingField } from "../../../protocol/src/schemas/plugin-settings.ts";

// The id names files and folders in the state folder, so it is one plain path segment.
const PACKAGE_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/u;

export function parseIdentity(value: unknown): PluginManifestIdentity | undefined {
  const fields = object(value);
  const stated = fields !== undefined && Object.hasOwn(fields, "digest");
  const keys = ["origin", "id", "version", ...(stated ? ["digest"] : [])];
  if (!fields || !exactKeys(fields, keys)) return undefined;
  const origin = text(fields["origin"], 2_048);
  const id = text(fields["id"]);
  const version = text(fields["version"], 128);
  const digest = text(fields["digest"], 80);
  if (
    origin === undefined ||
    id === undefined ||
    !PACKAGE_ID.test(id) ||
    version === undefined ||
    !validPinnedVersion(version) ||
    (stated && (digest === undefined || !/^sha256:[a-f0-9]{64}$/u.test(digest)))
  ) {
    return undefined;
  }
  return { origin, id, version, ...(digest === undefined ? {} : { digest }) };
}

export function parseContribution(
  value: unknown,
): PluginManifestContributionDeclaration | undefined {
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

export function commandArray(value: unknown): PluginManifest["commands"] | undefined {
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
  if (!fields) return undefined;
  const flag = ["includeText", "includeResults"].find((name) => Object.hasOwn(fields, name));
  if (
    !exactKeys(fields, flag === undefined ? ["event", "activation"] : ["event", "activation", flag])
  )
    return undefined;
  const event = text(fields["event"]);
  const activation = text(fields["activation"]);
  if (event === undefined || activation === undefined) return undefined;
  if (flag === undefined) return { event, activation };
  // Each flag belongs to one event: text to message.committed, results to message.before_request.
  if (fields[flag] !== true) return undefined;
  if (flag === "includeText")
    return event === "message.committed" ? { event, activation, includeText: true } : undefined;
  return event === "message.before_request"
    ? { event, activation, includeResults: true }
    : undefined;
}

export function hookArray(value: unknown): PluginManifest["hooks"] | undefined {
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

export function runtimeArray(value: unknown): PluginManifest["runtimes"] | undefined {
  if (!Array.isArray(value) || value.length > 64) return undefined;
  const result: PluginManifest["runtimes"][number][] = [];
  for (const item of value) {
    const parsed = parseRuntime(item);
    if (parsed === undefined) return undefined;
    result.push(parsed);
  }
  return result;
}

export function parseConditionalPrompt(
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

export function descriptorArray<K extends ContributionDescriptor["kind"]>(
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

export function parseChildRoles(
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

export function parseSecretSettings(value: unknown): readonly PluginSecretSetting[] | undefined {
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

/** A channel needs the `channel` capability and `<id>Senders` and `<id>Approvers` text settings. */
export function parseChannels(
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

export function parseMenus(
  value: unknown,
  commandNames: ReadonlySet<string>,
): readonly PluginManifestMenu[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) return undefined;
  const parsed: PluginManifestMenu[] = [];
  for (const item of value) {
    const fields = object(item);
    if (!fields) return undefined;
    const { prefill, ...rest } = fields;
    if (!exactKeys(rest, ["id", "target", "label", "command"])) return undefined;
    if (Object.hasOwn(fields, "prefill") && text(prefill, 128) === undefined) return undefined;
    const { id, target, label, command } = rest;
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

export function parseProvides(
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

export function parseToolTitles(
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

export function isHostValue(value: unknown): value is PluginHostValue {
  return PLUGIN_HOST_VALUES.some((known) => known === value);
}

/** Every entry is one printable line with nothing hidden in it: the review shows it as written. */
export function parseMachineUse(value: unknown): PluginMachineUse {
  const fields = required(object(value), "machineUse");
  const known: readonly string[] = PLUGIN_MACHINE_USE_KEYS;
  const result: Record<string, readonly string[]> = {};
  for (const [key, entries] of Object.entries(fields)) {
    if (!known.includes(key)) reject("invalid-metadata", `machineUse.${key}`);
    const lines = required(stringArray(entries, 128), `machineUse.${key}`);
    if (lines.some((line) => showHidden(line) !== line))
      reject("invalid-metadata", `machineUse.${key}`);
    result[key] = lines;
  }
  return result;
}

export function parseEngines(value: unknown): { readonly sypi: string } {
  const fields = required(object(value), "engines");
  const sypi = text(fields["sypi"], 128);
  if (!exactKeys(fields, ["sypi"]) || sypi === undefined || !supportedRange(sypi))
    reject("invalid-metadata", "engines.sypi");
  return { sypi };
}
