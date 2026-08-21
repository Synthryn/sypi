import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  isContractIdentifier,
  isSha256Digest,
  normalizeJsonValue,
  parseJsonStrict,
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type ContractResult,
  type ExtensionManifest,
  type JsonObject,
  type JsonValue,
  type ResourceProfile,
} from "@sytui/spec";

const MANIFEST_REVISION = "0.1";
const CONTRACT_ID = "sytui.core";
const CONTRACT_REVISION = "0.2";
const CONTRACT_SEMANTIC_HASH = "181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26";
const MAX_STRING_LENGTH = 4_096;
const MAX_PACKAGE_BYTES = 1_048_576;
const MAX_THEMES = 32;
const MAX_TOKEN_SETS = 64;
const MAX_TOKEN_VALUES = 512;
const MAX_KEYMAPS = 64;
const MAX_KEY_BINDINGS = 512;
const MAX_KEY_SEQUENCE = 8;
const MAX_RECIPES = 256;
const MAX_RECIPE_VARIANTS = 32;
const MAX_ICONS = 512;
const MAX_ICON_SETS = 64;
const MAX_SCENE_TEMPLATES = 128;
const MAX_SCENE_NODES = 1_024;
const MAX_SCENE_DEPTH = 64;
const MAX_CAPABILITIES = 256;
const MAX_PLATFORMS = 64;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const LICENSE_TOKEN_PATTERN = /^(?:[A-Z][A-Za-z0-9.+-]*|LicenseRef-[A-Za-z0-9.-]+)$/u;
const RESOURCE_FIELDS = [
  "memoryBytes",
  "stackBytes",
  "executionMicros",
  "hostCallMicros",
  "messageBytes",
  "sceneNodes",
  "sceneDepth",
  "pendingTasks",
  "eventsPerSecond",
  "outputBytes",
  "terminalOperations",
  "writeBoundaries",
  "persistentStateBytes",
  "restartsPerMinute",
] as const satisfies readonly (keyof ResourceProfile)[];
const PACKAGE_LIMIT_FIELDS = [
  "packageBytes",
  "themes",
  "tokenSets",
  "tokenValues",
  "keymaps",
  "keyBindings",
  "recipes",
  "recipeVariants",
  "iconSets",
  "icons",
  "sceneTemplates",
  "sceneNodes",
] as const;
const LOADER_OPTION_KEYS = [
  "capabilities",
  "contractRange",
  "devMode",
  "expectedSemanticHash",
  "platform",
  "profile",
  "resourceLimits",
  "supportedContractRange",
] as const;

export type DeclarativeManifest = Omit<ExtensionManifest, "extensionClass"> &
  Readonly<{ readonly extensionClass: "declarative" }>;

export interface DeclarativeTheme {
  readonly id: string;
  readonly mode: "adaptive" | "dark" | "light";
  readonly tokenSetId: string;
  readonly recipeIds: readonly string[];
  readonly iconSetId: string | null;
  readonly keymapId: string | null;
}

export interface DeclarativeTokenSet {
  readonly id: string;
  readonly values: Readonly<Record<string, string>>;
  readonly aliases: Readonly<Record<string, string>>;
}

export interface DeclarativeKeyBinding {
  readonly keys: readonly string[];
  readonly command: string;
  readonly when: string | null;
}

export interface DeclarativeKeymap {
  readonly id: string;
  readonly bindings: readonly DeclarativeKeyBinding[];
}

export interface DeclarativeRecipeVariant {
  readonly name: string;
  readonly when: string;
  readonly values: Readonly<Record<string, string>>;
}

export interface DeclarativeRecipe {
  readonly id: string;
  readonly base: Readonly<Record<string, string>>;
  readonly variants: readonly DeclarativeRecipeVariant[];
}

export interface DeclarativeIcon {
  readonly id: string;
  readonly unicode: string;
  readonly ascii: string;
}

export interface DeclarativeIconSet {
  readonly id: string;
  readonly icons: readonly DeclarativeIcon[];
}

export type DeclarativeSceneNodeKind = "input" | "list" | "slot" | "text" | "view";

export interface DeclarativeSceneNode {
  readonly id: string;
  readonly kind: DeclarativeSceneNodeKind;
  readonly text: string | null;
  readonly label: string | null;
  readonly value: string | null;
  readonly recipeId: string | null;
  readonly children: readonly DeclarativeSceneNode[];
}

export interface DeclarativeSceneTemplate {
  readonly id: string;
  readonly root: DeclarativeSceneNode;
}

export interface DeclarativePackageResources {
  readonly themes: readonly DeclarativeTheme[];
  readonly tokenSets: readonly DeclarativeTokenSet[];
  readonly keymaps: readonly DeclarativeKeymap[];
  readonly recipes: readonly DeclarativeRecipe[];
  readonly iconSets: readonly DeclarativeIconSet[];
  readonly sceneTemplates: readonly DeclarativeSceneTemplate[];
}

export type DeclarativePackageSource =
  | Readonly<{ readonly kind: "bundled" }>
  | Readonly<{ readonly kind: "registry"; readonly reference: string }>
  | Readonly<{ readonly kind: "local"; readonly path: string }>;

export interface DeclarativePackage {
  readonly manifest: DeclarativeManifest;
  readonly source: DeclarativePackageSource;
  readonly resources: DeclarativePackageResources;
}

export interface DeclarativePackageLimits {
  readonly packageBytes: number;
  readonly themes: number;
  readonly tokenSets: number;
  readonly tokenValues: number;
  readonly keymaps: number;
  readonly keyBindings: number;
  readonly recipes: number;
  readonly recipeVariants: number;
  readonly iconSets: number;
  readonly icons: number;
  readonly sceneTemplates: number;
  readonly sceneNodes: number;
  readonly memoryBytes: number;
  readonly stackBytes: number;
  readonly executionMicros: number;
  readonly hostCallMicros: number;
  readonly messageBytes: number;
  readonly sceneDepth: number;
  readonly pendingTasks: number;
  readonly eventsPerSecond: number;
  readonly outputBytes: number;
  readonly terminalOperations: number;
  readonly writeBoundaries: number;
  readonly persistentStateBytes: number;
  readonly restartsPerMinute: number;
}

export const DEFAULT_DECLARATIVE_PACKAGE_LIMITS: DeclarativePackageLimits = Object.freeze({
  packageBytes: MAX_PACKAGE_BYTES,
  themes: MAX_THEMES,
  tokenSets: MAX_TOKEN_SETS,
  tokenValues: MAX_TOKEN_VALUES,
  keymaps: MAX_KEYMAPS,
  keyBindings: MAX_KEY_BINDINGS,
  recipes: MAX_RECIPES,
  recipeVariants: MAX_RECIPE_VARIANTS,
  iconSets: MAX_ICON_SETS,
  icons: MAX_ICONS,
  sceneTemplates: MAX_SCENE_TEMPLATES,
  sceneNodes: MAX_SCENE_NODES,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 8 * 1024 * 1024,
  executionMicros: 5_000_000,
  hostCallMicros: 1_000_000,
  messageBytes: 1_048_576,
  sceneDepth: MAX_SCENE_DEPTH,
  pendingTasks: 1_024,
  eventsPerSecond: 10_000,
  outputBytes: 4 * 1024 * 1024,
  terminalOperations: 16_384,
  writeBoundaries: 16_384,
  persistentStateBytes: 16 * 1024 * 1024,
  restartsPerMinute: 60,
});

export interface DeclarativeLoaderOptions {
  readonly platform: string;
  readonly profile: string;
  readonly contractRange?: string;
  readonly supportedContractRange?: string;
  readonly capabilities?: readonly string[];
  readonly resourceLimits?: Partial<DeclarativePackageLimits>;
  readonly expectedSemanticHash?: string;
  readonly devMode?: boolean;
}

export interface LoadedDeclarativePackage {
  readonly package: DeclarativePackage;
  readonly grantedCapabilities: readonly string[];
}

export function computeDeclarativePackageDigest(resources: DeclarativePackageResources): string {
  const normalized = normalizeJsonValue(resources);
  if (!normalized.ok) throw new TypeError("declarative resources must be JSON values");
  return sha256Text(serializeCanonicalJson(normalized.value));
}

export function validateDeclarativeManifest(value: unknown): ContractResult<DeclarativeManifest> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  return parseManifest(normalized.value);
}

export function loadDeclarativePackage(
  value: unknown,
  options: DeclarativeLoaderOptions,
): ContractResult<LoadedDeclarativePackage> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const optionsResult = parseLoaderOptions(options);
  if (!optionsResult.ok) return optionsResult;
  const packageObject = asObject(normalized.value);
  if (packageObject === null || !hasExactKeys(packageObject, ["manifest", "resources", "source"])) {
    return malformed("a closed declarative package", safeValue(normalized.value));
  }

  const manifestResult = parseManifest(packageObject["manifest"]);
  if (!manifestResult.ok) return manifestResult;
  const resourcesResult = parseResources(packageObject["resources"]);
  if (!resourcesResult.ok) return resourcesResult;
  const sourceResult = parseSource(packageObject["source"]);
  if (!sourceResult.ok) return sourceResult;

  const packageBytes = new TextEncoder().encode(
    serializeCanonicalJson(normalized.value),
  ).byteLength;
  const digest = sha256Text(serializeCanonicalJson(packageObject["resources"]));
  if (digest !== manifestResult.value.artifactDigest) {
    return failure(
      "SYTUI_HASH_MISMATCH",
      "contract-mismatch",
      "the declarative resource digest to match artifactDigest",
      `${safeValue(digest)}:${safeValue(manifestResult.value.artifactDigest)}`,
      "restore the immutable resource bytes or publish a new artifact digest",
      "never",
    );
  }

  const policy = validateHostPolicy(
    manifestResult.value,
    sourceResult.value,
    resourcesResult.value,
    packageBytes,
    optionsResult.value,
  );
  if (!policy.ok) return policy;

  const packageValue = Object.freeze({
    manifest: manifestResult.value,
    source: sourceResult.value,
    resources: resourcesResult.value,
  });
  return contractSuccess(
    Object.freeze({ package: packageValue, grantedCapabilities: policy.value }),
  );
}

export function parseDeclarativePackage(
  text: unknown,
  options: DeclarativeLoaderOptions,
): ContractResult<LoadedDeclarativePackage> {
  if (typeof text !== "string") return malformed("bounded JSON text", safeValue(text));
  const parsed = parseJsonStrict(text);
  if (!parsed.ok) return parsed;
  return loadDeclarativePackage(parsed.value, options);
}

function parseManifest(value: JsonValue): ContractResult<DeclarativeManifest> {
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

function parseResources(value: JsonValue): ContractResult<DeclarativePackageResources> {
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

function parseSource(value: JsonValue): ContractResult<DeclarativePackageSource> {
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

function validateHostPolicy(
  manifest: DeclarativeManifest,
  source: DeclarativePackageSource,
  resources: DeclarativePackageResources,
  packageBytes: number,
  options: DeclarativeLoaderOptions,
): ContractResult<readonly string[]> {
  if (!isContractIdentifier(options.platform) || !isContractIdentifier(options.profile)) {
    return malformed("bounded host platform and profile identifiers", "invalid host policy");
  }
  if (!manifest.platforms.includes("universal") && !manifest.platforms.includes(options.platform)) {
    return failure(
      "SYTUI_PROFILE_UNSUPPORTED",
      "contract-mismatch",
      `platform ${options.platform} or universal package support`,
      manifest.platforms.join(","),
      "select a package published for the current platform",
    );
  }
  if (manifest.resourceProfile.profileId !== options.profile) {
    return failure(
      "SYTUI_PROFILE_UNSUPPORTED",
      "contract-mismatch",
      `resource profile ${options.profile}`,
      manifest.resourceProfile.profileId,
      "select a package with the exact host resource profile",
    );
  }
  const range = options.contractRange ?? options.supportedContractRange;
  if (range === undefined) {
    return malformed(
      "an explicit supported contract range in declarative loader options",
      "missing contract range",
    );
  }
  if (!isRevisionInRange(manifest.contractRevision, range)) {
    return failure(
      "SYTUI_CONTRACT_REVISION_UNSUPPORTED",
      "contract-mismatch",
      `contract revision in ${range}`,
      manifest.contractRevision,
      "publish against a contract revision supported by this host",
    );
  }
  if (
    manifest.semanticHash !== CONTRACT_SEMANTIC_HASH ||
    (options.expectedSemanticHash !== undefined &&
      options.expectedSemanticHash !== CONTRACT_SEMANTIC_HASH)
  ) {
    return failure(
      "SYTUI_HASH_MISMATCH",
      "contract-mismatch",
      CONTRACT_SEMANTIC_HASH,
      options.expectedSemanticHash ?? manifest.semanticHash,
      "publish against the trusted SyTUI semantic contract",
      "never",
    );
  }
  const limits = mergeLimits(options.resourceLimits);
  if (!validLimits(limits)) {
    return malformed("non-negative safe integer host resource limits", "invalid resource limits");
  }
  const limitFailure = validateLimits(manifest.resourceProfile, resources, packageBytes, limits);
  if (!limitFailure.ok) return limitFailure;
  if (source.kind === "local" && options.devMode !== true) {
    return failure(
      "SYTUI_MANIFEST_MALFORMED",
      "invalid-input",
      "an explicit dev mode for mutable local package paths",
      "local source",
      "enable devMode only for local development packages; publish immutable artifacts for normal loading",
    );
  }
  const capabilities = options.capabilities ?? [];
  if (capabilities.some((capability) => !isContractIdentifier(capability))) {
    return malformed("bounded host capability identifiers", "invalid capabilities");
  }
  const granted: string[] = [];
  for (const request of manifest.capabilityRequests) {
    const available = capabilities.includes(request.capability);
    if (request.required && !available) {
      return failure(
        "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
        "unavailable-capability",
        request.capability,
        "unavailable",
        "enable the required capability or select a package with optional capability use",
      );
    }
    if (available && !granted.includes(request.capability)) granted.push(request.capability);
  }
  return contractSuccess(Object.freeze(granted));
}

function validateLimits(
  profile: ResourceProfile,
  resources: DeclarativePackageResources,
  packageBytes: number,
  limits: DeclarativePackageLimits,
): ContractResult<null> {
  const counts: Readonly<Record<string, number>> = {
    packageBytes,
    themes: resources.themes.length,
    tokenSets: resources.tokenSets.length,
    tokenValues: resources.tokenSets.reduce(
      (count, tokenSet) =>
        count + Object.keys(tokenSet.values).length + Object.keys(tokenSet.aliases).length,
      0,
    ),
    keymaps: resources.keymaps.length,
    keyBindings: resources.keymaps.reduce((count, keymap) => count + keymap.bindings.length, 0),
    recipes: resources.recipes.length,
    recipeVariants: resources.recipes.reduce((count, recipe) => count + recipe.variants.length, 0),
    iconSets: resources.iconSets.length,
    icons: resources.iconSets.reduce((count, iconSet) => count + iconSet.icons.length, 0),
    sceneTemplates: resources.sceneTemplates.length,
    sceneNodes: resources.sceneTemplates.reduce(
      (count, template) => count + countSceneNodes(template.root),
      0,
    ),
  };
  for (const field of PACKAGE_LIMIT_FIELDS) {
    const count = counts[field];
    if (count === undefined || count > limits[field]) {
      return failure(
        "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        "resource-limit",
        `${field} no greater than ${limits[field]}`,
        `${field}:${count ?? "unknown"}`,
        "reduce the declarative package to the host resource limit",
      );
    }
  }
  for (const field of RESOURCE_FIELDS) {
    if (profile[field] > limits[field]) {
      return failure(
        "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        "resource-limit",
        `${field} no greater than ${limits[field]}`,
        `${field}:${profile[field]}`,
        "publish a package with a resource profile within the host limit",
      );
    }
  }
  const maximumTemplateNodes = resources.sceneTemplates.reduce(
    (maximum, template) => Math.max(maximum, countSceneNodes(template.root)),
    0,
  );
  const maximumTemplateDepth = resources.sceneTemplates.reduce(
    (maximum, template) => Math.max(maximum, countSceneDepth(template.root)),
    0,
  );
  if (maximumTemplateNodes > profile.sceneNodes || maximumTemplateDepth > profile.sceneDepth) {
    return failure(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      "resource-limit",
      `scene templates within declared profile ${profile.sceneNodes}:${profile.sceneDepth}`,
      `${maximumTemplateNodes}:${maximumTemplateDepth}`,
      "publish a resource profile that bounds every declarative scene template",
    );
  }
  return contractSuccess(null);
}

function parseThemes(value: JsonValue): readonly DeclarativeTheme[] | null {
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

function parseTokenSets(value: JsonValue): readonly DeclarativeTokenSet[] | null {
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

function parseKeymaps(value: JsonValue): readonly DeclarativeKeymap[] | null {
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

function parseRecipes(value: JsonValue): readonly DeclarativeRecipe[] | null {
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

function parseIconSets(value: JsonValue): readonly DeclarativeIconSet[] | null {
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

function parseSceneTemplates(value: JsonValue): readonly DeclarativeSceneTemplate[] | null {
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

function parseSceneNode(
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

function validateReferences(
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

function sceneHasMissingRecipe(
  node: DeclarativeSceneNode,
  recipes: readonly DeclarativeRecipe[],
): boolean {
  return (
    (node.recipeId !== null && !hasId(recipes, node.recipeId)) ||
    node.children.some((child) => sceneHasMissingRecipe(child, recipes))
  );
}

function parseCapabilities(value: JsonValue): DeclarativeManifest["capabilityRequests"] | null {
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

function parseResourceProfile(value: JsonValue): ResourceProfile | null {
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

function parsePublisher(value: JsonValue): DeclarativeManifest["publisher"] | null {
  const object = asObject(value);
  if (object === null) return null;
  const name = readText(object, "name");
  const source = readText(object, "source");
  if (name === null || source === null || !source.startsWith("https://")) return null;
  return Object.freeze({ name, source });
}

function parseNullableDigest(value: JsonValue | undefined): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && isSha256Digest(value) ? value : undefined;
}

function parseStringRecord(
  value: JsonValue,
  maximum: number,
): Readonly<Record<string, string>> | null {
  const object = asObject(value);
  if (object === null || Object.keys(object).length > maximum) return null;
  const output: Record<string, string> = {};
  for (const [key, child] of Object.entries(object)) {
    if (!isIdentifier(key) || typeof child !== "string" || !isText(child)) return null;
    output[key] = child;
  }
  return Object.freeze(output);
}

function parseIdentifierArray(value: JsonValue, maximum: number): readonly string[] | null {
  const array = parseStringArray(value, maximum, "identifier list");
  if (
    array === null ||
    array.some((item) => !isIdentifier(item) || array.indexOf(item) !== array.lastIndexOf(item))
  )
    return null;
  return array;
}

function parseStringArray(
  value: JsonValue,
  maximum: number,
  label: string,
): readonly string[] | null {
  const array = boundedArray(value, maximum);
  if (array === null) return null;
  const output: string[] = [];
  for (const entry of array) {
    if (typeof entry !== "string" || !isText(entry)) return null;
    output.push(entry);
  }
  if (label.length === 0) return null;
  return Object.freeze(output);
}

function parseNullableIdentifier(object: JsonObject, key: string): string | null | undefined {
  const value = object[key];
  if (value === null) return null;
  return typeof value === "string" && isIdentifier(value) ? value : undefined;
}

function parseNullableText(object: JsonObject, key: string): string | null | undefined {
  const value = object[key];
  if (value === null) return null;
  return typeof value === "string" && isText(value) ? value : undefined;
}

function readNullableIdentifier(object: JsonObject, key: string): string | null | undefined {
  return parseNullableIdentifier(object, key);
}

function readIdentifier(object: JsonObject, key: string): string | null {
  const value = readString(object, key);
  return value !== null && isIdentifier(value) ? value : null;
}

function readText(object: JsonObject, key: string): string | null {
  const value = readString(object, key);
  return value !== null && isText(value) ? value : null;
}

function readString(object: JsonObject, key: string): string | null {
  const value = object[key];
  return typeof value === "string" ? value : null;
}

function readNumber(object: JsonObject, key: string): number | null {
  const value = object[key];
  return typeof value === "number" ? value : null;
}

function boundedArray(value: JsonValue | undefined, maximum: number): readonly JsonValue[] | null {
  return Array.isArray(value) && value.length <= maximum ? value : null;
}

function asObject(value: JsonValue | undefined): JsonObject | null {
  return isJsonObject(value) ? value : null;
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return (
    value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value)
  );
}

function hasExactKeys<const Keys extends readonly string[]>(
  object: JsonObject,
  keys: Keys,
): object is JsonObject & Readonly<{ [Key in Keys[number]]: JsonValue }> {
  const actual = Object.keys(object);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(object, key));
}

function hasOnlyKeys(object: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(object).every((key) => keys.some((expected) => expected === key));
}

function uniqueById<T extends Readonly<{ readonly id: string }>>(
  values: readonly T[],
): readonly T[] | null {
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value !== undefined && values.findIndex((candidate) => candidate.id === value.id) !== index)
      return null;
  }
  return Object.freeze(values);
}

function hasId(values: readonly Readonly<{ readonly id: string }>[], id: string): boolean {
  return values.some((value) => value.id === id);
}

function countSceneNodes(node: DeclarativeSceneNode): number {
  return 1 + node.children.reduce((count, child) => count + countSceneNodes(child), 0);
}

function countSceneDepth(node: DeclarativeSceneNode): number {
  return 1 + node.children.reduce((maximum, child) => Math.max(maximum, countSceneDepth(child)), 0);
}

function parseLoaderOptions(value: unknown): ContractResult<DeclarativeLoaderOptions> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (object === null || !hasOnlyKeys(object, LOADER_OPTION_KEYS)) {
    return malformed("closed declarative loader options", safeValue(normalized.value));
  }
  const platform = readString(object, "platform");
  const profile = readString(object, "profile");
  const contractRange = optionalText(object["contractRange"]);
  const supportedContractRange = optionalText(object["supportedContractRange"]);
  const expectedSemanticHash = optionalDigest(object["expectedSemanticHash"]);
  const capabilities = optionalIdentifierArray(object["capabilities"], MAX_CAPABILITIES);
  const resourceLimits = parseResourceLimitOverrides(object["resourceLimits"]);
  const devMode = object["devMode"];
  if (
    platform === null ||
    profile === null ||
    !isContractIdentifier(platform) ||
    !isContractIdentifier(profile) ||
    contractRange === null ||
    supportedContractRange === null ||
    (contractRange !== undefined &&
      supportedContractRange !== undefined &&
      contractRange !== supportedContractRange) ||
    expectedSemanticHash === null ||
    capabilities === null ||
    resourceLimits === null ||
    (devMode !== undefined && typeof devMode !== "boolean")
  ) {
    return malformed("bounded declarative loader options", "invalid host policy");
  }
  const parsedOptions: DeclarativeLoaderOptions = {
    platform,
    profile,
    ...(contractRange === undefined ? {} : { contractRange }),
    ...(supportedContractRange === undefined ? {} : { supportedContractRange }),
    ...(expectedSemanticHash === undefined ? {} : { expectedSemanticHash }),
    ...(capabilities === undefined ? {} : { capabilities }),
    ...(resourceLimits === undefined ? {} : { resourceLimits }),
    ...(devMode === undefined ? {} : { devMode }),
  };
  return contractSuccess(Object.freeze(parsedOptions));
}

function optionalText(value: JsonValue | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "string" && isText(value) ? value : null;
}

function optionalDigest(value: JsonValue | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  return isSha256Digest(value) ? value : null;
}

function optionalIdentifierArray(
  value: JsonValue | undefined,
  maximum: number,
): readonly string[] | undefined | null {
  if (value === undefined) return undefined;
  return parseIdentifierArray(value, maximum);
}

function parseResourceLimitOverrides(
  value: JsonValue | undefined,
): Readonly<Partial<Record<keyof DeclarativePackageLimits, number>>> | undefined | null {
  if (value === undefined) return undefined;
  const object = asObject(value);
  if (object === null) return null;
  const output: Partial<Record<keyof DeclarativePackageLimits, number>> = {};
  for (const key of Object.keys(object)) {
    if (!isLimitField(key)) return null;
    const limit = object[key];
    if (typeof limit !== "number" || !isLimitValue(limit)) return null;
    output[key] = limit;
  }
  return Object.freeze(output);
}

function isLimitField(value: string): value is keyof DeclarativePackageLimits {
  return (
    PACKAGE_LIMIT_FIELDS.some((field) => field === value) ||
    RESOURCE_FIELDS.some((field) => field === value)
  );
}

function mergeLimits(
  overrides: Partial<DeclarativePackageLimits> | undefined,
): DeclarativePackageLimits {
  return Object.freeze({ ...DEFAULT_DECLARATIVE_PACKAGE_LIMITS, ...overrides });
}

function validLimits(limits: DeclarativePackageLimits): boolean {
  for (const field of PACKAGE_LIMIT_FIELDS) {
    if (!isLimitValue(limits[field])) return false;
  }
  for (const field of RESOURCE_FIELDS) {
    if (!isLimitValue(limits[field])) return false;
  }
  return true;
}

function isLimitValue(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isIdentifier(value: string): boolean {
  return IDENTIFIER_PATTERN.test(value);
}

function isText(value: string): boolean {
  if (value.length > MAX_STRING_LENGTH) return false;
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return false;
  }
  return true;
}

function isUint64(value: string): boolean {
  return /^(0|[1-9]\d{0,19})$/u.test(value);
}

function isLicenseExpression(value: string): boolean {
  if (!isText(value)) return false;
  const tokens = value.match(/\(|\)|[A-Za-z0-9.+-]+/gu);
  if (tokens === null || tokens.length === 0 || tokens.join("") !== value.replaceAll(" ", ""))
    return false;
  let expectLicense = true;
  let depth = 0;
  for (const token of tokens) {
    if (expectLicense) {
      if (token === "(") {
        depth += 1;
        continue;
      }
      if (
        token === "AND" ||
        token === "OR" ||
        token === "WITH" ||
        !LICENSE_TOKEN_PATTERN.test(token)
      )
        return false;
      expectLicense = false;
    } else if (token === ")") {
      if (depth === 0) return false;
      depth -= 1;
    } else if (token === "AND" || token === "OR" || token === "WITH") {
      expectLicense = true;
    } else {
      return false;
    }
  }
  return !expectLicense && depth === 0;
}

function isRevisionInRange(revision: string, range: string): boolean {
  const revisionParts = parseRevisionParts(revision);
  if (revisionParts === null || !isText(range)) return false;
  const terms = range
    .trim()
    .split(/\s+/u)
    .filter((term) => term.length > 0);
  if (terms.length === 0) return false;
  for (const term of terms) {
    const match = /^(>=|<=|>|<|=|\^)?(0|[1-9]\d*)\.(0|[1-9]\d*|x|\*)$/u.exec(term);
    if (match === null) return false;
    const operator = match[1] ?? "=";
    const majorText = match[2];
    const minorText = match[3];
    if (majorText === undefined || minorText === undefined) return false;
    const major = Number(majorText);
    if (!Number.isSafeInteger(major)) return false;
    if (minorText === "x" || minorText === "*") {
      if (operator !== "=" || revisionParts[0] !== major) return false;
      continue;
    }
    const minor = Number(minorText);
    if (!Number.isSafeInteger(minor)) return false;
    const comparison = compareRevision(revisionParts, [major, minor]);
    if (
      (operator === "=" && comparison !== 0) ||
      (operator === "^" && (revisionParts[0] !== major || revisionParts[1] < minor)) ||
      (operator === ">=" && comparison < 0) ||
      (operator === "<=" && comparison > 0) ||
      (operator === ">" && comparison <= 0) ||
      (operator === "<" && comparison >= 0)
    )
      return false;
  }
  return true;
}

function parseRevisionParts(value: string): readonly [number, number] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return Number.isSafeInteger(major) && Number.isSafeInteger(minor) ? [major, minor] : null;
}

function compareRevision(
  left: readonly [number, number],
  right: readonly [number, number],
): number {
  if (left[0] !== right[0]) return left[0] - right[0];
  return left[1] - right[1];
}

function safeValue(value: unknown): string {
  if (typeof value === "string") return isIdentifier(value) ? value : `<string:${value.length}>`;
  if (value === null) return "null";
  if (Array.isArray(value)) return `<array:${value.length}>`;
  return `<${typeof value}>`;
}

function failure(
  code:
    | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
    | "SYTUI_CONTRACT_REVISION_UNSUPPORTED"
    | "SYTUI_HASH_MISMATCH"
    | "SYTUI_MANIFEST_MALFORMED"
    | "SYTUI_PROFILE_UNSUPPORTED"
    | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
  errorClass: "contract-mismatch" | "invalid-input" | "resource-limit" | "unavailable-capability",
  expected: string,
  received: string,
  remedy: string,
  retryability: "after-correction" | "never" = "after-correction",
): ContractResult<never> {
  return contractFailure({
    code,
    class: errorClass,
    operation: "manifest.verify",
    expected: [expected],
    received: [received],
    remedy,
    retryability,
    terminalOutcome: errorClass === "unavailable-capability" ? "unavailable" : "rejected",
    context: contractErrorContext({ contractId: CONTRACT_ID, contractRevision: CONTRACT_REVISION }),
  });
}

function malformed(expected: string, received: string): ContractResult<never> {
  return failure(
    "SYTUI_MANIFEST_MALFORMED",
    "invalid-input",
    expected,
    received,
    "send one closed, schema-valid declarative package with bounded values",
  );
}
