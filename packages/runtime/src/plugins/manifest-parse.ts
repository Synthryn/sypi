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
      "clientSurfaces",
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

  const clientSurfaces = parseClientSurfaces(fields["clientSurfaces"]);
  if (clientSurfaces === undefined && Object.hasOwn(fields, "clientSurfaces"))
    reject("invalid-metadata");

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
      ...(Object.hasOwn(ui, "modes") ? ["modes"] : []),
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
  const modes = ui["modes"];
  if (
    Object.hasOwn(ui, "modes") &&
    (!Array.isArray(modes) ||
      modes.length === 0 ||
      new Set(modes).size !== modes.length ||
      !modes.every((mode) => PLUGIN_UI_MODES.some((known) => known === mode)))
  )
    reject("invalid-metadata");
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
    impact: {
      staticPrompt,
      conditionalPrompt,
      modelCalls: { beforeInvocation, afterInvocation },
      contextBytes,
      tokens,
    },
  };
}
