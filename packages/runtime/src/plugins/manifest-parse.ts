import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  type PluginManifest,
  type PluginManifestIdentity,
  PLUGIN_GUIDED_SETUPS,
  PLUGIN_UI_MODES,
  PLUGIN_RESPONSE_BYTES,
  type PluginGuidedSetup,
  type PluginUiMode,
} from "../../../protocol/src/schemas/plugin-manifest.ts";
import {
  object,
  exactKeys,
  reject,
  text,
  stringArray,
  supportedRange,
  required,
  MAX_ARRAY_ITEMS,
} from "./manifest-values.ts";
import {
  parseIdentity,
  runtimeArray,
  commandArray,
  descriptorArray,
  parseChildRoles,
  hookArray,
  isHostValue,
  parseSecretSettings,
  parseChannels,
  parseToolTitles,
  parseMenus,
  parseProvides,
  parseConditionalPrompt,
  parseContribution,
  parseMachineUse,
  parseEngines,
} from "./manifest-declarations.ts";
import { parseClientSurfaces } from "./manifest-client-surfaces.ts";
import { parsePluginSettings } from "../../../protocol/src/schemas/plugin-settings.ts";

export function parseManifest(value: ControlValue): PluginManifest {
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
  const keys: readonly string[] = [
    ...rootKeys,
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
    "clientSurfaces",
    "machineUse",
    "engines",
  ];
  if (!fields) reject("invalid-metadata");
  const unknown = Object.keys(fields).find((key) => !keys.includes(key));
  if (unknown !== undefined) reject("invalid-metadata", unknown);
  const absent = rootKeys.find((key) => !Object.hasOwn(fields, key));
  if (absent !== undefined) reject("invalid-metadata", absent);
  if (fields["manifestVersion"] !== 1) reject("unsupported-manifest-version", "manifestVersion");

  const identity = required(parseIdentity(fields["identity"]), "identity");
  const hostProtocol = required(text(fields["hostProtocol"], 128), "hostProtocol");
  if (!supportedRange(hostProtocol)) reject("invalid-metadata", "hostProtocol");
  const platforms = required(stringArray(fields["platforms"], 64), "platforms");
  if (platforms.length === 0) reject("invalid-metadata", "platforms");
  const rawDependencies = fields["dependencies"];
  if (!Array.isArray(rawDependencies) || rawDependencies.length > 1_024)
    reject("invalid-metadata", "dependencies");
  const rawEntry = required(object(fields["entry"]), "entry");
  const runtimes = required(runtimeArray(fields["runtimes"]), "runtimes");
  const commands = required(commandArray(fields["commands"]), "commands");
  const tools = required(descriptorArray(fields["tools"], "tool"), "tools");
  const loops = required(descriptorArray(fields["loops"] ?? [], "loop"), "loops");
  const childRoles = required(
    parseChildRoles(
      fields["childRoles"] ?? [],
      new Set([
        ...commands.map((command) => command.id),
        ...tools.map((tool) => tool.contributionId),
      ]),
    ),
    "childRoles",
  );
  const providers = required(descriptorArray(fields["providers"] ?? [], "provider"), "providers");
  const hooks = required(hookArray(fields["hooks"]), "hooks");
  const ui = required(object(fields["ui"]), "ui");
  const state = required(object(fields["state"]), "state");
  const requestedCapabilities = required(
    stringArray(fields["requestedCapabilities"], 256),
    "requestedCapabilities",
  );
  const impact = required(object(fields["impact"]), "impact");

  const dependencies: PluginManifestIdentity[] = [];
  for (const dependency of rawDependencies) {
    dependencies.push(required(parseIdentity(dependency), "dependencies"));
  }

  let entry: PluginManifest["entry"];
  if (rawEntry["kind"] === "declarative" && exactKeys(rawEntry, ["kind"])) {
    entry = { kind: "declarative" };
  } else if (rawEntry["kind"] === "process" && exactKeys(rawEntry, ["kind", "command", "args"])) {
    const command = text(rawEntry["command"], 1_024);
    const args = stringArray(rawEntry["args"], 256);
    if (command === undefined || args === undefined) reject("invalid-metadata", "entry");
    entry = { kind: "process", command, args };
  } else {
    reject("invalid-metadata", "entry");
  }

  const hostValues = fields["hostValues"] ?? [];
  if (
    !Array.isArray(hostValues) ||
    new Set(hostValues).size !== hostValues.length ||
    !hostValues.every(isHostValue)
  )
    reject("invalid-metadata", "hostValues");

  const secretSettings =
    fields["secretSettings"] === undefined
      ? undefined
      : parseSecretSettings(fields["secretSettings"]);
  if (fields["secretSettings"] !== undefined && secretSettings === undefined)
    reject("invalid-metadata", "secretSettings");

  const settings =
    fields["settings"] === undefined ? undefined : parsePluginSettings(fields["settings"]);
  if (fields["settings"] !== undefined && settings === undefined)
    reject("invalid-metadata", "settings");

  const channels =
    fields["channels"] === undefined
      ? undefined
      : parseChannels(fields["channels"], settings, requestedCapabilities);
  if (fields["channels"] !== undefined && channels === undefined)
    reject("invalid-metadata", "channels");

  const displayName =
    fields["displayName"] === undefined ? undefined : text(fields["displayName"], 64);
  const toolTitles = parseToolTitles(
    fields["toolTitles"],
    new Set(tools.map((tool) => tool.contributionId)),
  );
  if (fields["displayName"] !== undefined && displayName === undefined)
    reject("invalid-metadata", "displayName");
  if (toolTitles === undefined) reject("invalid-metadata", "toolTitles");

  const menus = parseMenus(fields["menus"], new Set(commands.map((command) => command.name)));
  if (menus === undefined) reject("invalid-metadata", "menus");

  const provides = parseProvides(
    fields["provides"],
    new Set(commands.map((command) => command.name)),
  );
  if (provides === undefined) reject("invalid-metadata", "provides");

  const clientSurfaces = parseClientSurfaces(fields["clientSurfaces"]);
  if (clientSurfaces === undefined && Object.hasOwn(fields, "clientSurfaces"))
    reject("invalid-metadata", "clientSurfaces");

  const guidedSetup = fields["guidedSetup"];
  if (guidedSetup !== undefined && !PLUGIN_GUIDED_SETUPS.some((known) => known === guidedSetup))
    reject("invalid-metadata", "guidedSetup");

  const maxResponseBytes = fields["maxResponseBytes"];
  if (
    maxResponseBytes !== undefined &&
    (typeof maxResponseBytes !== "number" ||
      !Number.isSafeInteger(maxResponseBytes) ||
      maxResponseBytes < PLUGIN_RESPONSE_BYTES.min ||
      maxResponseBytes > PLUGIN_RESPONSE_BYTES.max)
  )
    reject("invalid-metadata", "maxResponseBytes");

  const permissionMode = fields["permissionMode"];
  if (
    (permissionMode !== undefined && permissionMode !== "inherit-profile") ||
    (permissionMode === "inherit-profile" && requestedCapabilities.length !== 0)
  )
    reject("invalid-metadata", "permissionMode");
  if (new Set(requestedCapabilities).size !== requestedCapabilities.length)
    reject("invalid-metadata", "requestedCapabilities");

  if (
    !exactKeys(ui, [
      "portable",
      "surfaces",
      ...(Object.hasOwn(ui, "richRenderers") ? ["richRenderers"] : []),
      ...(Object.hasOwn(ui, "layouts") ? ["layouts"] : []),
      ...(Object.hasOwn(ui, "modes") ? ["modes"] : []),
    ]) ||
    typeof ui["portable"] !== "boolean"
  )
    reject("invalid-metadata", "ui");
  if (
    !exactKeys(state, [
      "schema",
      "concurrentGenerationWrites",
      ...(Object.hasOwn(state, "migrateFrom") ? ["migrateFrom", "migration"] : []),
    ]) ||
    typeof state["schema"] !== "number" ||
    !Number.isSafeInteger(state["schema"]) ||
    state["schema"] < 0 ||
    typeof state["concurrentGenerationWrites"] !== "boolean"
  )
    reject("invalid-metadata", "state");
  if (
    !exactKeys(impact, [
      "staticPrompt",
      "conditionalPrompt",
      "modelCalls",
      "contextBytes",
      "tokens",
    ])
  )
    reject("invalid-metadata", "impact");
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
      reject("invalid-metadata", "state.migration");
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
    reject("invalid-metadata", "ui.richRenderers");
  const layouts = descriptorArray(ui["layouts"] ?? [], "layout");
  const modes = ui["modes"];
  if (
    Object.hasOwn(ui, "modes") &&
    (!Array.isArray(modes) ||
      modes.length === 0 ||
      new Set(modes).size !== modes.length ||
      !modes.every((mode) => PLUGIN_UI_MODES.some((known) => known === mode)))
  )
    reject("invalid-metadata", "ui.modes");
  const staticPrompt = stringArray(impact["staticPrompt"], 256);
  const conditionalPrompt = parseConditionalPrompt(impact["conditionalPrompt"]);
  const modelCalls = object(impact["modelCalls"]);
  const beforeInvocation = modelCalls && text(modelCalls["beforeInvocation"]);
  const afterInvocation = modelCalls && text(modelCalls["afterInvocation"]);
  const contextBytes = parseContribution(impact["contextBytes"]);
  const tokens = parseContribution(impact["tokens"]);
  if (surfaces === undefined) reject("invalid-metadata", "ui.surfaces");
  if (layouts === undefined) reject("invalid-metadata", "ui.layouts");
  if (
    staticPrompt === undefined ||
    conditionalPrompt === undefined ||
    !modelCalls ||
    !exactKeys(modelCalls, ["beforeInvocation", "afterInvocation"]) ||
    beforeInvocation === undefined ||
    afterInvocation === undefined ||
    contextBytes === undefined ||
    tokens === undefined
  )
    reject("invalid-metadata", "impact");

  const machineUse =
    fields["machineUse"] === undefined ? undefined : parseMachineUse(fields["machineUse"]);
  const engines = fields["engines"] === undefined ? undefined : parseEngines(fields["engines"]);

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
      ...(Array.isArray(modes) ? { modes: modes as PluginUiMode[] } : {}),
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
    ...(maxResponseBytes === undefined ? {} : { maxResponseBytes: maxResponseBytes }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(Object.hasOwn(fields, "toolTitles") ? { toolTitles } : {}),
    ...(Object.hasOwn(fields, "menus") ? { menus } : {}),
    ...(Object.hasOwn(fields, "provides") ? { provides } : {}),
    ...(clientSurfaces === undefined ? {} : { clientSurfaces }),
    ...(permissionMode === "inherit-profile" ? { permissionMode } : {}),
    ...(machineUse === undefined ? {} : { machineUse }),
    ...(engines === undefined ? {} : { engines }),
    impact: {
      staticPrompt,
      conditionalPrompt,
      modelCalls: { beforeInvocation, afterInvocation },
      contextBytes,
      tokens,
    },
  };
}
