import {
  contractSuccess,
  isContractIdentifier,
  normalizeJsonValue,
  type ContractResult,
  type JsonValue,
  type ResourceProfile,
} from "@sytui/spec";
import type {
  DeclarativeLoaderOptions,
  DeclarativeManifest,
  DeclarativePackageSource,
  DeclarativePackageLimits,
  DeclarativePackageResources,
} from "./declarative-types.ts";
import {
  CONTRACT_SEMANTIC_HASH,
  DEFAULT_DECLARATIVE_PACKAGE_LIMITS,
  LOADER_OPTION_KEYS,
  MAX_CAPABILITIES,
  PACKAGE_LIMIT_FIELDS,
  RESOURCE_FIELDS,
} from "./declarative-limits.ts";
import { failure, malformed } from "./declarative-errors.ts";
import {
  asObject,
  countSceneDepth,
  countSceneNodes,
  hasOnlyKeys,
  isRevisionInRange,
  optionalDigest,
  optionalIdentifierArray,
  optionalText,
  readString,
  safeValue,
} from "./declarative-values.ts";

export function validateHostPolicy(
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

export function validateLimits(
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

export function parseLoaderOptions(value: unknown): ContractResult<DeclarativeLoaderOptions> {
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

export function parseResourceLimitOverrides(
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

export function isLimitField(value: string): value is keyof DeclarativePackageLimits {
  return (
    PACKAGE_LIMIT_FIELDS.some((field) => field === value) ||
    RESOURCE_FIELDS.some((field) => field === value)
  );
}

export function mergeLimits(
  overrides: Partial<DeclarativePackageLimits> | undefined,
): DeclarativePackageLimits {
  return Object.freeze({ ...DEFAULT_DECLARATIVE_PACKAGE_LIMITS, ...overrides });
}

export function validLimits(limits: DeclarativePackageLimits): boolean {
  for (const field of PACKAGE_LIMIT_FIELDS) {
    if (!isLimitValue(limits[field])) return false;
  }
  for (const field of RESOURCE_FIELDS) {
    if (!isLimitValue(limits[field])) return false;
  }
  return true;
}

export function isLimitValue(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
