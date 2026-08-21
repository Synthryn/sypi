import {
  contractSuccess,
  isContractIdentifier,
  isSha256Digest,
  validateContractValue,
  type ContractResult,
  type JsonValue,
  type ResourceProfile,
} from "@sytui/spec";
import type {
  DeclarativeIcon,
  DeclarativeIconSet,
  DeclarativeKeyBinding,
  DeclarativeKeymap,
  DeclarativeManifest,
  DeclarativePackageSource,
  DeclarativePackageResources,
  DeclarativeRecipe,
  DeclarativeRecipeVariant,
  DeclarativeSceneNode,
  DeclarativeSceneTemplate,
  DeclarativeTheme,
  DeclarativeTokenSet,
} from "./declarative-types.ts";
import {
  CONTRACT_ID,
  CONTRACT_REVISION,
  MANIFEST_REVISION,
  MAX_CAPABILITIES,
  MAX_ICONS,
  MAX_ICON_SETS,
  MAX_KEY_BINDINGS,
  MAX_KEYMAPS,
  MAX_KEY_SEQUENCE,
  MAX_PLATFORMS,
  MAX_RECIPES,
  MAX_RECIPE_VARIANTS,
  MAX_SCENE_DEPTH,
  MAX_SCENE_NODES,
  MAX_SCENE_TEMPLATES,
  MAX_TOKEN_SETS,
  MAX_TOKEN_VALUES,
  MAX_THEMES,
  RESOURCE_FIELDS,
  VERSION_PATTERN,
} from "./declarative-limits.ts";
import { malformed } from "./declarative-errors.ts";
import {
  asObject,
  boundedArray,
  hasExactKeys,
  hasId,
  isLicenseExpression,
  isText,
  isUint64,
  parseIdentifierArray,
  parseNullableDigest,
  parseNullableText,
  parseStringArray,
  parseStringRecord,
  readIdentifier,
  readNumber,
  readNullableIdentifier,
  readString,
  readText,
  safeValue,
  uniqueById,
} from "./declarative-values.ts";

export function parseManifest(value: JsonValue): ContractResult<DeclarativeManifest> {
  const schemaResult = validateContractValue("ExtensionManifest", value);
  if (!schemaResult.ok) return schemaResult;
  const object = asObject(value);
  if (
    object === null ||
    !hasExactKeys(object, [
      "artifactDigest",
      "artifactVersion",
      "capabilityRequests",
      "contractId",
      "contractRevision",
      "contributionId",
      "displayName",
      "extensionClass",
      "licenseExpression",
      "manifestRevision",
      "packageId",
      "platforms",
      "provenanceDigest",
      "publisher",
      "resourceProfile",
      "semanticHash",
      "stateSchemaRevision",
    ]) ||
    object["extensionClass"] !== "declarative"
  ) {
    return malformed("a declarative extension manifest", safeValue(object?.["extensionClass"]));
  }

  const manifestRevision = readString(object, "manifestRevision");
  const packageId = readString(object, "packageId");
  const artifactVersion = readString(object, "artifactVersion");
  const artifactDigest = readString(object, "artifactDigest");
  const contractId = readString(object, "contractId");
  const contractRevision = readString(object, "contractRevision");
  const semanticHash = readString(object, "semanticHash");
  const contributionId = readString(object, "contributionId");
  const displayName = readString(object, "displayName");
  const stateSchemaRevision = readString(object, "stateSchemaRevision");
  const licenseExpression = readString(object, "licenseExpression");
  const capabilities = parseCapabilities(object["capabilityRequests"]);
  const resourceProfile = parseResourceProfile(object["resourceProfile"]);
  const platforms = parseStringArray(object["platforms"], MAX_PLATFORMS, "platforms");
  const publisher = parsePublisher(object["publisher"]);
  const provenanceDigest = parseNullableDigest(object["provenanceDigest"]);
  if (
    manifestRevision === null ||
    packageId === null ||
    artifactVersion === null ||
    artifactDigest === null ||
    contractId === null ||
    contractRevision === null ||
    semanticHash === null ||
    contributionId === null ||
    displayName === null ||
    stateSchemaRevision === null ||
    licenseExpression === null ||
    capabilities === null ||
    resourceProfile === null ||
    platforms === null ||
    publisher === null ||
    provenanceDigest === undefined
  ) {
    return malformed("a schema-validated declarative extension manifest", "invalid manifest field");
  }
  if (
    manifestRevision !== MANIFEST_REVISION ||
    contractId !== CONTRACT_ID ||
    contractRevision !== CONTRACT_REVISION ||
    !isContractIdentifier(packageId) ||
    !isContractIdentifier(contributionId) ||
    !VERSION_PATTERN.test(artifactVersion) ||
    !isSha256Digest(artifactDigest) ||
    !isSha256Digest(semanticHash) ||
    !isUint64(stateSchemaRevision) ||
    !isLicenseExpression(licenseExpression) ||
    platforms.length === 0 ||
    platforms.some((platform) => !isContractIdentifier(platform))
  ) {
    return malformed("valid declarative manifest identity, license, and digest fields", packageId);
  }
  if (resourceProfile.profileId.length === 0 || !isContractIdentifier(resourceProfile.profileId)) {
    return malformed("a bounded resource profile identifier", resourceProfile.profileId);
  }
  return contractSuccess(
    Object.freeze({
      manifestRevision,
      packageId,
      artifactVersion,
      artifactDigest,
      contractId,
      contractRevision,
      semanticHash,
      contributionId,
      displayName,
      extensionClass: "declarative",
      capabilityRequests: capabilities,
      resourceProfile,
      stateSchemaRevision,
      platforms,
      licenseExpression,
      publisher,
      provenanceDigest,
    }),
  );
}

export function parseResources(value: JsonValue): ContractResult<DeclarativePackageResources> {
  const object = asObject(value);
  if (
    object === null ||
    !hasExactKeys(object, [
      "iconSets",
      "keymaps",
      "recipes",
      "sceneTemplates",
      "themes",
      "tokenSets",
    ])
  ) {
    return malformed("closed declarative resource collections", safeValue(value));
  }
  const themes = parseThemes(object["themes"]);
  const tokenSets = parseTokenSets(object["tokenSets"]);
  const keymaps = parseKeymaps(object["keymaps"]);
  const recipes = parseRecipes(object["recipes"]);
  const iconSets = parseIconSets(object["iconSets"]);
  const sceneTemplates = parseSceneTemplates(object["sceneTemplates"]);
  if (
    themes === null ||
    tokenSets === null ||
    keymaps === null ||
    recipes === null ||
    iconSets === null ||
    sceneTemplates === null
  ) {
    return malformed(
      "bounded declarative themes, tokens, keymaps, recipes, icons, and scenes",
      "invalid resources",
    );
  }
  const references = validateReferences(
    themes,
    tokenSets,
    keymaps,
    recipes,
    iconSets,
    sceneTemplates,
  );
  if (!references.ok) return references;
  return contractSuccess(
    Object.freeze({ themes, tokenSets, keymaps, recipes, iconSets, sceneTemplates }),
  );
}

export function parseSource(value: JsonValue): ContractResult<DeclarativePackageSource> {
  const object = asObject(value);
  if (object === null) return malformed("an explicit declarative package source", safeValue(value));
  const kind = readString(object, "kind");
  if (kind === "bundled" && hasExactKeys(object, ["kind"])) {
    return contractSuccess(Object.freeze({ kind }));
  }
  if (kind === "registry" && hasExactKeys(object, ["kind", "reference"])) {
    const reference = readString(object, "reference");
    if (reference !== null && isContractIdentifier(reference)) {
      return contractSuccess(Object.freeze({ kind, reference }));
    }
  }
  if (kind === "local" && hasExactKeys(object, ["kind", "path"])) {
    const path = readString(object, "path");
    if (path !== null && path.length > 0 && isText(path)) {
      return contractSuccess(Object.freeze({ kind, path }));
    }
  }
  return malformed("bundled, registry, or explicit local package source", safeValue(kind));
}

export function parseThemes(value: JsonValue): readonly DeclarativeTheme[] | null {
  const array = boundedArray(value, MAX_THEMES);
  if (array === null) return null;
  const output: DeclarativeTheme[] = [];
  for (const entry of array) {
    const object = asObject(entry);
    if (
      object === null ||
      !hasExactKeys(object, ["iconSetId", "id", "keymapId", "mode", "recipeIds", "tokenSetId"])
    )
      return null;
    const id = readIdentifier(object, "id");
    const mode = readString(object, "mode");
    const tokenSetId = readIdentifier(object, "tokenSetId");
    const recipeIds = parseIdentifierArray(object["recipeIds"], MAX_RECIPES);
    const iconSetId = readNullableIdentifier(object, "iconSetId");
    const keymapId = readNullableIdentifier(object, "keymapId");
    if (
      id === null ||
      tokenSetId === null ||
      recipeIds === null ||
      iconSetId === undefined ||
      keymapId === undefined
    )
      return null;
    if (mode !== "adaptive" && mode !== "dark" && mode !== "light") return null;
    output.push(Object.freeze({ id, mode, tokenSetId, recipeIds, iconSetId, keymapId }));
  }
  return uniqueById(output);
}

export function parseTokenSets(value: JsonValue): readonly DeclarativeTokenSet[] | null {
  const array = boundedArray(value, MAX_TOKEN_SETS);
  if (array === null) return null;
  const output: DeclarativeTokenSet[] = [];
  for (const entry of array) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["aliases", "id", "values"])) return null;
    const id = readIdentifier(object, "id");
    const values = parseStringRecord(object["values"], MAX_TOKEN_VALUES);
    const aliases = parseStringRecord(object["aliases"], MAX_TOKEN_VALUES);
    if (id === null || values === null || aliases === null) return null;
    output.push(Object.freeze({ id, values, aliases }));
  }
  return uniqueById(output);
}

export function parseKeymaps(value: JsonValue): readonly DeclarativeKeymap[] | null {
  const array = boundedArray(value, MAX_KEYMAPS);
  if (array === null) return null;
  const output: DeclarativeKeymap[] = [];
  for (const entry of array) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["bindings", "id"])) return null;
    const id = readIdentifier(object, "id");
    const bindingsValue = boundedArray(object["bindings"], MAX_KEY_BINDINGS);
    if (id === null || bindingsValue === null) return null;
    const bindings: DeclarativeKeyBinding[] = [];
    for (const bindingValue of bindingsValue) {
      const binding = asObject(bindingValue);
      if (binding === null || !hasExactKeys(binding, ["command", "keys", "when"])) return null;
      const command = readIdentifier(binding, "command");
      const keys = parseStringArray(binding["keys"], MAX_KEY_SEQUENCE, "key sequence");
      const when = parseNullableText(binding, "when");
      if (command === null || keys === null || when === undefined || keys.length === 0) return null;
      bindings.push(Object.freeze({ keys, command, when }));
    }
    output.push(Object.freeze({ id, bindings: Object.freeze(bindings) }));
  }
  return uniqueById(output);
}

export function parseRecipes(value: JsonValue): readonly DeclarativeRecipe[] | null {
  const array = boundedArray(value, MAX_RECIPES);
  if (array === null) return null;
  const output: DeclarativeRecipe[] = [];
  for (const entry of array) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["base", "id", "variants"])) return null;
    const id = readIdentifier(object, "id");
    const base = parseStringRecord(object["base"], MAX_TOKEN_VALUES);
    const variantsValue = boundedArray(object["variants"], MAX_RECIPE_VARIANTS);
    if (id === null || base === null || variantsValue === null) return null;
    const variants: DeclarativeRecipeVariant[] = [];
    for (const variantValue of variantsValue) {
      const variant = asObject(variantValue);
      if (variant === null || !hasExactKeys(variant, ["name", "values", "when"])) return null;
      const name = readIdentifier(variant, "name");
      const when = readText(variant, "when");
      const values = parseStringRecord(variant["values"], MAX_TOKEN_VALUES);
      if (name === null || when === null || values === null) return null;
      variants.push(Object.freeze({ name, when, values }));
    }
    output.push(Object.freeze({ id, base, variants: Object.freeze(variants) }));
  }
  return uniqueById(output);
}

export function parseIconSets(value: JsonValue): readonly DeclarativeIconSet[] | null {
  const array = boundedArray(value, MAX_ICON_SETS);
  if (array === null) return null;
  const output: DeclarativeIconSet[] = [];
  for (const entry of array) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["icons", "id"])) return null;
    const id = readIdentifier(object, "id");
    const iconsValue = boundedArray(object["icons"], MAX_ICONS);
    if (id === null || iconsValue === null) return null;
    const icons: DeclarativeIcon[] = [];
    for (const iconValue of iconsValue) {
      const icon = asObject(iconValue);
      if (icon === null || !hasExactKeys(icon, ["ascii", "id", "unicode"])) return null;
      const iconId = readIdentifier(icon, "id");
      const unicode = readText(icon, "unicode");
      const ascii = readText(icon, "ascii");
      if (iconId === null || unicode === null || ascii === null) return null;
      icons.push(Object.freeze({ id: iconId, unicode, ascii }));
    }
    const uniqueIcons = uniqueById(icons);
    if (uniqueIcons === null) return null;
    output.push(Object.freeze({ id, icons: uniqueIcons }));
  }
  return uniqueById(output);
}

export function parseSceneTemplates(value: JsonValue): readonly DeclarativeSceneTemplate[] | null {
  const array = boundedArray(value, MAX_SCENE_TEMPLATES);
  if (array === null) return null;
  const output: DeclarativeSceneTemplate[] = [];
  for (const entry of array) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["id", "root"])) return null;
    const id = readIdentifier(object, "id");
    const root = parseSceneNode(object["root"], 0, { count: 0, ids: [] });
    if (id === null || root === null) return null;
    output.push(Object.freeze({ id, root }));
  }
  return uniqueById(output);
}

export function parseSceneNode(
  value: JsonValue,
  depth: number,
  state: { count: number; ids: string[] },
): DeclarativeSceneNode | null {
  if (depth >= MAX_SCENE_DEPTH || state.count >= MAX_SCENE_NODES) return null;
  const object = asObject(value);
  if (
    object === null ||
    !hasExactKeys(object, ["children", "id", "kind", "label", "recipeId", "text", "value"])
  )
    return null;
  const id = readIdentifier(object, "id");
  const kind = readString(object, "kind");
  const text = parseNullableText(object, "text");
  const label = parseNullableText(object, "label");
  const valueText = parseNullableText(object, "value");
  const recipeId = readNullableIdentifier(object, "recipeId");
  const children = boundedArray(object["children"], MAX_SCENE_NODES);
  if (
    id === null ||
    text === undefined ||
    label === undefined ||
    valueText === undefined ||
    recipeId === undefined ||
    children === null ||
    (kind !== "input" &&
      kind !== "list" &&
      kind !== "slot" &&
      kind !== "text" &&
      kind !== "view") ||
    state.ids.includes(id)
  ) {
    return null;
  }
  state.count += 1;
  state.ids.push(id);
  const parsedChildren: DeclarativeSceneNode[] = [];
  for (const child of children) {
    const parsed = parseSceneNode(child, depth + 1, state);
    if (parsed === null) return null;
    parsedChildren.push(parsed);
  }
  return Object.freeze({
    id,
    kind,
    text,
    label,
    value: valueText,
    recipeId,
    children: Object.freeze(parsedChildren),
  });
}

export function validateReferences(
  themes: readonly DeclarativeTheme[],
  tokenSets: readonly DeclarativeTokenSet[],
  keymaps: readonly DeclarativeKeymap[],
  recipes: readonly DeclarativeRecipe[],
  iconSets: readonly DeclarativeIconSet[],
  sceneTemplates: readonly DeclarativeSceneTemplate[],
): ContractResult<null> {
  for (const theme of themes) {
    if (
      !hasId(tokenSets, theme.tokenSetId) ||
      (theme.iconSetId !== null && !hasId(iconSets, theme.iconSetId)) ||
      (theme.keymapId !== null && !hasId(keymaps, theme.keymapId))
    ) {
      return malformed("declarative references to existing resources", theme.id);
    }
    if (theme.recipeIds.some((recipeId) => !hasId(recipes, recipeId))) {
      return malformed("declarative references to existing recipes", theme.id);
    }
  }
  for (const template of sceneTemplates) {
    if (sceneHasMissingRecipe(template.root, recipes))
      return malformed("scene recipes declared by the package", template.id);
  }
  return contractSuccess(null);
}

export function sceneHasMissingRecipe(
  node: DeclarativeSceneNode,
  recipes: readonly DeclarativeRecipe[],
): boolean {
  return (
    (node.recipeId !== null && !hasId(recipes, node.recipeId)) ||
    node.children.some((child) => sceneHasMissingRecipe(child, recipes))
  );
}

export function parseCapabilities(
  value: JsonValue,
): DeclarativeManifest["capabilityRequests"] | null {
  const array = boundedArray(value, MAX_CAPABILITIES);
  if (array === null) return null;
  const output: DeclarativeManifest["capabilityRequests"][number][] = [];
  for (const entry of array) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["capability", "required", "scope"])) return null;
    const capability = readIdentifier(object, "capability");
    const required = object["required"];
    const scope = readIdentifier(object, "scope");
    if (
      capability === null ||
      typeof required !== "boolean" ||
      scope === null ||
      output.some((item) => item.capability === capability && item.scope === scope)
    )
      return null;
    output.push(Object.freeze({ capability, required, scope }));
  }
  return Object.freeze(output);
}

export function parseResourceProfile(value: JsonValue): ResourceProfile | null {
  const object = asObject(value);
  if (object === null) return null;
  const profileId = readString(object, "profileId");
  const revision = readString(object, "revision");
  if (profileId === null || revision !== "0.1") return null;
  const values: Partial<Record<keyof ResourceProfile, number>> = {};
  for (const field of RESOURCE_FIELDS) {
    const numberValue = readNumber(object, field);
    if (numberValue === null || !Number.isSafeInteger(numberValue) || numberValue < 0) return null;
    values[field] = numberValue;
  }
  if (
    values.memoryBytes === undefined ||
    values.stackBytes === undefined ||
    values.executionMicros === undefined ||
    values.hostCallMicros === undefined ||
    values.messageBytes === undefined ||
    values.sceneNodes === undefined ||
    values.sceneDepth === undefined ||
    values.pendingTasks === undefined ||
    values.eventsPerSecond === undefined ||
    values.outputBytes === undefined ||
    values.terminalOperations === undefined ||
    values.writeBoundaries === undefined ||
    values.persistentStateBytes === undefined ||
    values.restartsPerMinute === undefined
  )
    return null;
  return Object.freeze({
    profileId,
    revision,
    memoryBytes: values.memoryBytes,
    stackBytes: values.stackBytes,
    executionMicros: values.executionMicros,
    hostCallMicros: values.hostCallMicros,
    messageBytes: values.messageBytes,
    sceneNodes: values.sceneNodes,
    sceneDepth: values.sceneDepth,
    pendingTasks: values.pendingTasks,
    eventsPerSecond: values.eventsPerSecond,
    outputBytes: values.outputBytes,
    terminalOperations: values.terminalOperations,
    writeBoundaries: values.writeBoundaries,
    persistentStateBytes: values.persistentStateBytes,
    restartsPerMinute: values.restartsPerMinute,
  });
}

export function parsePublisher(value: JsonValue): DeclarativeManifest["publisher"] | null {
  const object = asObject(value);
  if (object === null) return null;
  const name = readText(object, "name");
  const source = readText(object, "source");
  if (name === null || source === null || !source.startsWith("https://")) return null;
  return Object.freeze({ name, source });
}
