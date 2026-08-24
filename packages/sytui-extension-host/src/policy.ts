import {
  SYTUI_CORE_REVISION,
  isContractIdentifier,
  isSha256Digest,
  normalizeJsonValue,
  serializeCanonicalJson,
  type JsonObject,
  type JsonValue,
  type ResourceProfile,
} from "@sytui/spec";
import {
  isValidExtensionApiRange,
  isValidExtensionApiVersion,
  satisfiesExtensionApi,
  SYTUI_EXTENSION_API_VERSION,
} from "@sytui/extension-sdk";
import {
  isLegacyCompatibilityActive,
  parseLegacyExtensionApiCompatibility,
} from "./legacy-compatibility.ts";

import {
  componentFailure,
  componentSuccess,
  MAX_COMPONENT_CAPABILITIES,
  MAX_COMPONENT_IMPORTS,
  type ComponentCapabilityRequest,
  type ComponentHostAdmissionOptions,
  type ComponentGrant,
  type ComponentHostAdmission,
  type ComponentHostPolicy,
  type ComponentHostResult,
  type ComponentImportRule,
  type ComponentManifest,
  type ComponentRunnerBudget,
} from "./contracts.ts";

const MANIFEST_KEYS = Object.freeze([
  "artifactDigest",
  "artifactVersion",
  "capabilityRequests",
  "contractId",
  "contractRevision",
  "contributionId",
  "displayName",
  "extensionClass",
  "imports",
  "installationId",
  "instanceId",
  "licenseExpression",
  "manifestRevision",
  "packageId",
  "platforms",
  "provenanceDigest",
  "publisher",
  "resourceProfile",
  "semanticHash",
  "stateSchemaRevision",
]);
const POLICY_KEYS = Object.freeze([
  "applicationCapabilities",
  "importAllowlist",
  "resourceLimits",
  "supportedCapabilities",
  "userCapabilities",
]);
const RESOURCE_KEYS = Object.freeze([
  "eventsPerSecond",
  "executionMicros",
  "hostCallMicros",
  "memoryBytes",
  "messageBytes",
  "outputBytes",
  "pendingTasks",
  "persistentStateBytes",
  "profileId",
  "restartsPerMinute",
  "revision",
  "sceneDepth",
  "sceneNodes",
  "stackBytes",
  "terminalOperations",
  "writeBoundaries",
]);
const NUMERIC_RESOURCE_KEYS = Object.freeze([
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
] as const);
const REQUIRED_POSITIVE_RESOURCE_KEYS = Object.freeze([
  "memoryBytes",
  "stackBytes",
  "executionMicros",
  "hostCallMicros",
  "messageBytes",
  "sceneNodes",
  "sceneDepth",
  "eventsPerSecond",
  "outputBytes",
] as const);
const MAX_IDENTIFIER_LENGTH = 128;
const TEXT_ENCODER = new TextEncoder();

export function admitComponentHost(
  manifestValue: unknown,
  policyValue: unknown,
  options: ComponentHostAdmissionOptions = {},
): ComponentHostResult<ComponentHostAdmission> {
  const manifest = parseManifest(manifestValue);
  if (!manifest.ok) return manifest;
  const policy = parsePolicy(policyValue);
  if (!policy.ok) return policy;
  const compatibility = validateExtensionApi(manifest.value, policy.value, options);
  if (!compatibility.ok) return compatibility;
  const resources = validateResourceGrant(
    manifest.value.resourceProfile,
    policy.value.resourceLimits,
  );
  if (!resources.ok) return resources;
  const grant = resolveGrant(manifest.value, policy.value);
  if (!grant.ok) return grant;
  return componentSuccess(
    Object.freeze({ manifest: manifest.value, policy: policy.value, grant: grant.value }),
  );
}

export function normalizeComponentJson(
  value: unknown,
  operation: string,
): ComponentHostResult<JsonValue> {
  const normalized = normalizeJsonValue(value);
  if (normalized.ok) return componentSuccess(normalized.value);
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    operation,
    ["one acyclic closed JSON value"],
    [normalized.error.code],
    "send bounded value-only Component data without accessors or executable values",
  );
}

export function canonicalByteLength(value: JsonValue): number {
  return TEXT_ENCODER.encode(serializeCanonicalJson(value)).byteLength;
}

export function runnerBudget(profile: ResourceProfile): ComponentRunnerBudget {
  return Object.freeze({
    memoryBytes: profile.memoryBytes,
    stackBytes: profile.stackBytes,
    executionMicros: profile.executionMicros,
    hostCallMicros: profile.hostCallMicros,
    messageBytes: profile.messageBytes,
    sceneNodes: profile.sceneNodes,
    sceneDepth: profile.sceneDepth,
    pendingTasks: profile.pendingTasks,
    eventsPerSecond: profile.eventsPerSecond,
    outputBytes: profile.outputBytes,
  });
}

function parseManifest(value: unknown): ComponentHostResult<ComponentManifest> {
  const normalized = normalizeComponentJson(value, "component.manifest");
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (object === null || !hasExactKeys(object, MANIFEST_KEYS, ["extensionApi"])) {
    return invalidManifest("a closed Component manifest", "malformed manifest fields");
  }
  const manifestRevision = readString(object, "manifestRevision");
  const packageId = readIdentifier(object, "packageId");
  const artifactVersion = readString(object, "artifactVersion");
  const artifactDigest = readString(object, "artifactDigest");
  const contractId = readString(object, "contractId");
  const contractRevision = readString(object, "contractRevision");
  const semanticHash = readString(object, "semanticHash");
  const extensionApi = optionalString(object, "extensionApi");
  const contributionId = readIdentifier(object, "contributionId");
  const installationId = readIdentifier(object, "installationId");
  const instanceId = readIdentifier(object, "instanceId");
  const displayName = readString(object, "displayName");
  const extensionClass = readString(object, "extensionClass");
  const stateSchemaRevision = readString(object, "stateSchemaRevision");
  const licenseExpression = readString(object, "licenseExpression");
  const imports = parseStringList(object["imports"], MAX_COMPONENT_IMPORTS, isImportIdentifier);
  const capabilityRequests = parseCapabilityRequests(object["capabilityRequests"]);
  const resourceProfile = parseResourceProfile(object["resourceProfile"]);
  const platforms = parseStringList(object["platforms"], 16, isContractIdentifier);
  const publisher = parsePublisher(object["publisher"]);
  const provenanceDigest =
    object["provenanceDigest"] === null
      ? null
      : typeof object["provenanceDigest"] === "string" && isSha256Digest(object["provenanceDigest"])
        ? object["provenanceDigest"]
        : undefined;
  const invalidManifestFields = [
    manifestRevision !== "0.1",
    packageId === null,
    artifactVersion === null || !isArtifactVersion(artifactVersion),
    artifactDigest === null || !isSha256Digest(artifactDigest),
    contractId !== "sytui.core",
    contractRevision !== SYTUI_CORE_REVISION,
    semanticHash === null || !isSha256Digest(semanticHash),
    contributionId === null,
    installationId === null,
    instanceId === null,
    displayName === null ||
      displayName.length === 0 ||
      displayName.length > MAX_IDENTIFIER_LENGTH ||
      !isSafeText(displayName),
    extensionClass !== "component",
    stateSchemaRevision !== "0",
    imports === null,
    capabilityRequests === null,
    resourceProfile === null,
    platforms === null || platforms.length === 0,
    licenseExpression === null || !isLicenseExpression(licenseExpression),
    publisher === null,
    provenanceDigest === undefined,
  ].some(Boolean);
  if (invalidManifestFields) {
    return invalidManifest(
      "strict Component identity, contract, stateless lifecycle, imports, license, and profile",
      "invalid manifest value",
    );
  }
  if (extensionApi === null) {
    return invalidExtensionApi("invalid extensionApi value");
  }
  return componentSuccess(
    Object.freeze({
      manifestRevision: "0.1" as const,
      packageId: requiredString(packageId),
      artifactVersion: requiredString(artifactVersion),
      artifactDigest: requiredString(artifactDigest),
      contractId: "sytui.core" as const,
      contractRevision: SYTUI_CORE_REVISION,
      semanticHash: requiredString(semanticHash),
      ...(extensionApi === undefined ? {} : { extensionApi }),
      contributionId: requiredString(contributionId),
      installationId: requiredString(installationId),
      instanceId: requiredString(instanceId),
      displayName: requiredString(displayName),
      extensionClass: "component" as const,
      imports: requiredValue(imports),
      capabilityRequests: requiredValue(capabilityRequests),
      resourceProfile: requiredValue(resourceProfile),
      stateSchemaRevision: "0" as const,
      platforms: requiredValue(platforms),
      licenseExpression: requiredString(licenseExpression),
      publisher: requiredValue(publisher),
      provenanceDigest: requiredDefined(provenanceDigest),
    }),
  );
}

function parsePolicy(value: unknown): ComponentHostResult<ComponentHostPolicy> {
  const normalized = normalizeComponentJson(value, "component.policy");
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (
    object === null ||
    !hasExactKeys(object, POLICY_KEYS, [
      "extensionApiVersion",
      "requireExtensionApi",
      "legacyExtensionApiCompatibility",
    ])
  ) {
    return invalidPolicy("a closed host policy", "malformed policy fields");
  }
  const importAllowlist = parseImportRules(object["importAllowlist"]);
  const supportedCapabilities = parseStringList(
    object["supportedCapabilities"],
    MAX_COMPONENT_CAPABILITIES,
    isComponentCapability,
  );
  const applicationCapabilities = parseStringList(
    object["applicationCapabilities"],
    MAX_COMPONENT_CAPABILITIES,
    isComponentCapability,
  );
  const userCapabilities = parseStringList(
    object["userCapabilities"],
    MAX_COMPONENT_CAPABILITIES,
    isComponentCapability,
  );
  const resourceLimits = parseResourceProfile(object["resourceLimits"]);
  const extensionApiVersion = optionalString(object, "extensionApiVersion");
  const requireExtensionApi = object["requireExtensionApi"];
  const legacyExtensionApiCompatibility = parseLegacyExtensionApiCompatibility(
    object["legacyExtensionApiCompatibility"],
  );
  if (
    importAllowlist === null ||
    supportedCapabilities === null ||
    applicationCapabilities === null ||
    userCapabilities === null ||
    resourceLimits === null ||
    extensionApiVersion === null ||
    (extensionApiVersion !== undefined && !isValidExtensionApiVersion(extensionApiVersion)) ||
    (requireExtensionApi !== undefined && typeof requireExtensionApi !== "boolean") ||
    legacyExtensionApiCompatibility === null
  ) {
    return invalidPolicy("bounded imports, capabilities, and resources", "invalid policy value");
  }
  return componentSuccess(
    Object.freeze({
      importAllowlist,
      supportedCapabilities,
      applicationCapabilities,
      userCapabilities,
      resourceLimits,
      ...(extensionApiVersion === undefined ? {} : { extensionApiVersion }),
      ...(requireExtensionApi === undefined ? {} : { requireExtensionApi }),
      ...(legacyExtensionApiCompatibility === undefined ? {} : { legacyExtensionApiCompatibility }),
    }),
  );
}

function validateExtensionApi(
  manifest: ComponentManifest,
  policy: ComponentHostPolicy,
  options: ComponentHostAdmissionOptions,
): ComponentHostResult<null> {
  const range = manifest.extensionApi;
  if (range === undefined) {
    const legacy = policy.legacyExtensionApiCompatibility;
    if (legacy === undefined) {
      return componentFailure(
        "SYTUI_COMPONENT_API_RANGE_MISSING",
        "contract-mismatch",
        "component.compatibility",
        ["a declared extensionApi major.minor range"],
        ["missing extensionApi"],
        "publish the Component with an extensionApi range before loading it",
        { instanceId: manifest.instanceId },
        "after-correction",
      );
    }
    const nowEpochMs = options.nowEpochMs ?? Date.now();
    if (!isLegacyCompatibilityActive(legacy, nowEpochMs)) {
      return componentFailure(
        "SYTUI_COMPONENT_API_RANGE_MISSING",
        "contract-mismatch",
        "component.compatibility",
        ["a declared extensionApi major.minor range"],
        ["expired legacy extensionApi compatibility"],
        "publish the Component with an extensionApi range before the legacy compatibility window expires",
        { instanceId: manifest.instanceId },
        "after-correction",
      );
    }
    return componentSuccess(null);
  }
  if (!isValidExtensionApiRange(range)) {
    return componentFailure(
      "SYTUI_COMPONENT_API_RANGE_INVALID",
      "invalid-input",
      "component.compatibility",
      ["a space-separated major.minor extensionApi range"],
      ["invalid extensionApi range"],
      "set extensionApi to one or more supported major.minor comparators",
      { instanceId: manifest.instanceId },
      "after-correction",
    );
  }
  const version = policy.extensionApiVersion ?? SYTUI_EXTENSION_API_VERSION;
  if (!satisfiesExtensionApi(version, range)) {
    return componentFailure(
      "SYTUI_COMPONENT_API_UNSUPPORTED",
      "contract-mismatch",
      "component.compatibility",
      [`extensionApi ${version} satisfies the declared range`],
      ["incompatible extensionApi range"],
      "publish the Component for this host API range or select a compatible SyTUI host build",
      { instanceId: manifest.instanceId },
      "after-correction",
    );
  }
  return componentSuccess(null);
}

function invalidExtensionApi(received: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_API_RANGE_INVALID",
    "invalid-input",
    "component.compatibility",
    ["a string extensionApi major.minor comparator range"],
    [received],
    "set extensionApi to one or more supported major.minor comparators",
  );
}

function parseResourceProfile(value: JsonValue | undefined): ResourceProfile | null {
  const object = asObject(value);
  if (object === null || !hasExactKeys(object, RESOURCE_KEYS)) return null;
  const profileId = readString(object, "profileId");
  if (profileId === null || !isContractIdentifier(profileId) || object["revision"] !== "0.1") {
    return null;
  }
  const values: Partial<Record<(typeof NUMERIC_RESOURCE_KEYS)[number], number>> = {};
  for (const key of NUMERIC_RESOURCE_KEYS) {
    const field = object[key];
    if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0) return null;
    values[key] = field;
  }
  for (const key of REQUIRED_POSITIVE_RESOURCE_KEYS) {
    if ((values[key] ?? 0) === 0) return null;
  }
  if (
    values.terminalOperations !== 0 ||
    values.writeBoundaries !== 0 ||
    values.persistentStateBytes !== 0
  ) {
    return null;
  }
  return Object.freeze({
    profileId,
    revision: "0.1",
    memoryBytes: requiredNumber(values.memoryBytes),
    stackBytes: requiredNumber(values.stackBytes),
    executionMicros: requiredNumber(values.executionMicros),
    hostCallMicros: requiredNumber(values.hostCallMicros),
    messageBytes: requiredNumber(values.messageBytes),
    sceneNodes: requiredNumber(values.sceneNodes),
    sceneDepth: requiredNumber(values.sceneDepth),
    pendingTasks: requiredNumber(values.pendingTasks),
    eventsPerSecond: requiredNumber(values.eventsPerSecond),
    outputBytes: requiredNumber(values.outputBytes),
    terminalOperations: 0,
    writeBoundaries: 0,
    persistentStateBytes: 0,
    restartsPerMinute: requiredNumber(values.restartsPerMinute),
  });
}

function parseCapabilityRequests(
  value: JsonValue | undefined,
): readonly ComponentCapabilityRequest[] | null {
  if (!isJsonArray(value) || value.length > MAX_COMPONENT_CAPABILITIES) return null;
  const requests: ComponentCapabilityRequest[] = [];
  const identities: string[] = [];
  for (const entry of value) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["capability", "required", "scope"])) return null;
    const capability = readString(object, "capability");
    const scope = readString(object, "scope");
    if (
      capability === null ||
      !isContractIdentifier(capability) ||
      scope === null ||
      !isContractIdentifier(scope) ||
      typeof object["required"] !== "boolean"
    ) {
      return null;
    }
    const identity = `${capability}\u0000${scope}`;
    if (identities.includes(identity)) return null;
    identities.push(identity);
    requests.push(Object.freeze({ capability, required: object["required"], scope }));
  }
  return Object.freeze(requests);
}

function parseImportRules(value: JsonValue | undefined): readonly ComponentImportRule[] | null {
  if (!isJsonArray(value) || value.length > MAX_COMPONENT_IMPORTS) return null;
  const rules: ComponentImportRule[] = [];
  const imports: string[] = [];
  for (const entry of value) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["capability", "importId"])) return null;
    const importId = readString(object, "importId");
    const capability = readString(object, "capability");
    if (
      importId === null ||
      !isComponentImport(importId) ||
      capability === null ||
      !isContractIdentifier(capability) ||
      !importMatchesCapability(importId, capability) ||
      imports.includes(importId)
    ) {
      return null;
    }
    imports.push(importId);
    rules.push(Object.freeze({ importId, capability }));
  }
  return Object.freeze(rules);
}

function parsePublisher(
  value: JsonValue | undefined,
): Readonly<{ readonly name: string; readonly source: string }> | null {
  const object = asObject(value);
  if (object === null || !hasExactKeys(object, ["name", "source"])) return null;
  const name = readString(object, "name");
  const source = readString(object, "source");
  if (
    name === null ||
    name.length === 0 ||
    name.length > MAX_IDENTIFIER_LENGTH ||
    !isSafeText(name) ||
    source === null ||
    source.length === 0 ||
    source.length > 256 ||
    !isSafeText(source)
  ) {
    return null;
  }
  return Object.freeze({ name, source });
}

function validateResourceGrant(
  requested: ResourceProfile,
  limits: ResourceProfile,
): ComponentHostResult<null> {
  if (requested.profileId !== limits.profileId) {
    return componentFailure(
      "SYTUI_COMPONENT_RESOURCE_LIMIT",
      "resource-limit",
      "component.admit",
      [`resource profile ${limits.profileId}`],
      [`resource profile ${requested.profileId}`],
      "select the exact bounded host profile",
    );
  }
  for (const key of NUMERIC_RESOURCE_KEYS) {
    if (requested[key] > limits[key]) {
      return componentFailure(
        "SYTUI_COMPONENT_RESOURCE_LIMIT",
        "resource-limit",
        "component.admit",
        [`${key} no greater than ${limits[key]}`],
        [`${key}:${requested[key]}`],
        "reduce the Component resource profile before startup",
      );
    }
  }
  return componentSuccess(null);
}

function resolveGrant(
  manifest: ComponentManifest,
  policy: ComponentHostPolicy,
): ComponentHostResult<ComponentGrant> {
  const unknownRequest = manifest.capabilityRequests.find(
    (request) => !isComponentCapability(request.capability),
  );
  if (unknownRequest !== undefined) {
    return componentFailure(
      "SYTUI_COMPONENT_CAPABILITY_DENIED",
      "security-refusal",
      "component.admit",
      ["task.timer, diagnostics.structured, or an exact host-defined application capability"],
      [unknownRequest.capability],
      "remove the unknown capability from the Component manifest",
      { instanceId: manifest.instanceId },
      "never",
    );
  }
  const intersection = policy.supportedCapabilities.filter(
    (capability) =>
      policy.applicationCapabilities.includes(capability) &&
      policy.userCapabilities.includes(capability),
  );
  const declared = manifest.capabilityRequests.map((request) => request.capability);
  const grantedRequests = manifest.capabilityRequests.filter(
    (request) => intersection.includes(request.capability) && capabilityScopeAllowed(request),
  );
  const granted = sortedUnique(grantedRequests.map((request) => request.capability));
  const incompatibleImport = manifest.imports.find((importId) => {
    const rule = policy.importAllowlist.find((candidate) => candidate.importId === importId);
    return (
      rule !== undefined &&
      !manifest.capabilityRequests.some(
        (request) => request.capability === rule.capability && capabilityScopeAllowed(request),
      )
    );
  });
  if (incompatibleImport !== undefined) {
    return componentFailure(
      "SYTUI_COMPONENT_CAPABILITY_DENIED",
      "security-refusal",
      "component.admit",
      ["the imported capability at its supported scope"],
      [incompatibleImport],
      "request the import at the supported instance scope or remove it",
      { instanceId: manifest.instanceId },
      "never",
    );
  }
  const missingRequired = manifest.capabilityRequests.find(
    (request) =>
      request.required &&
      !grantedRequests.some(
        (grantedRequest) =>
          grantedRequest.capability === request.capability &&
          grantedRequest.scope === request.scope,
      ),
  );
  if (missingRequired !== undefined) {
    return componentFailure(
      "SYTUI_COMPONENT_CAPABILITY_DENIED",
      "unavailable-capability",
      "component.admit",
      [missingRequired.capability],
      ["unavailable"],
      "grant the required capability at every policy layer or remove the requirement",
      { instanceId: manifest.instanceId },
      "after-correction",
      "unavailable",
    );
  }
  for (const importId of manifest.imports) {
    const rule = policy.importAllowlist.find((candidate) => candidate.importId === importId);
    if (rule === undefined) {
      return componentFailure(
        "SYTUI_COMPONENT_IMPORT_DENIED",
        "security-refusal",
        "component.admit",
        ["an exact value-only import on the host allowlist"],
        [importId],
        "remove the denied import; broad WASI and host authority are unavailable",
        { instanceId: manifest.instanceId },
        "never",
      );
    }
    if (!declared.includes(rule.capability) || !granted.includes(rule.capability)) {
      return componentFailure(
        "SYTUI_COMPONENT_CAPABILITY_DENIED",
        "security-refusal",
        "component.admit",
        [`declared and effective capability ${rule.capability}`],
        [importId],
        "declare the import capability and grant it at every policy layer",
        { instanceId: manifest.instanceId },
        "never",
      );
    }
  }
  return componentSuccess(
    Object.freeze({
      capabilities: Object.freeze(granted),
      capabilityScopes: Object.freeze(
        grantedRequests.map((request) =>
          Object.freeze({ capability: request.capability, scope: request.scope }),
        ),
      ),
      imports: manifest.imports,
    }),
  );
}

function parseStringList(
  value: JsonValue | undefined,
  limit: number,
  predicate: (entry: string) => boolean,
): readonly string[] | null {
  if (!isJsonArray(value) || value.length > limit) return null;
  const output: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !predicate(entry) || output.includes(entry)) return null;
    output.push(entry);
  }
  return Object.freeze(output);
}

function isComponentImport(value: string): boolean {
  return (
    value === "sytui:diagnostics/write" ||
    value === "sytui:task/timer" ||
    /^sytui:application\/[a-z][a-z0-9.-]{0,63}\/(?:command|snapshot)$/u.test(value)
  );
}

function isComponentCapability(value: string): boolean {
  return (
    value === "diagnostics.structured" ||
    value === "task.timer" ||
    /^application\.[a-z][a-z0-9.-]{0,63}\.(?:command|snapshot)$/u.test(value)
  );
}

function capabilityScopeAllowed(request: ComponentCapabilityRequest): boolean {
  return (
    (request.capability !== "diagnostics.structured" && request.capability !== "task.timer") ||
    request.scope === "instance"
  );
}

function isImportIdentifier(value: string): boolean {
  return /^[a-z][a-z0-9.-]{0,63}:[A-Za-z0-9./_-]{1,128}$/u.test(value);
}

function importMatchesCapability(importId: string, capability: string): boolean {
  if (importId === "sytui:diagnostics/write") return capability === "diagnostics.structured";
  if (importId === "sytui:task/timer") return capability === "task.timer";
  const applicationImport =
    /^sytui:application\/([a-z][a-z0-9.-]{0,63})\/(command|snapshot)$/u.exec(importId);
  return (
    applicationImport !== null &&
    capability === `application.${applicationImport[1]}.${applicationImport[2]}`
  );
}

function isArtifactVersion(value: string): boolean {
  return /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/u.test(
    value,
  );
}

function isLicenseExpression(value: string): boolean {
  return value.length <= MAX_IDENTIFIER_LENGTH && /^[A-Za-z0-9][A-Za-z0-9.+() -]*$/u.test(value);
}

function isSafeText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return false;
  }
  return true;
}

function readIdentifier(object: JsonObject, key: string): string | null {
  const value = readString(object, key);
  return value !== null && value.length <= MAX_IDENTIFIER_LENGTH && isContractIdentifier(value)
    ? value
    : null;
}

function readString(object: JsonObject, key: string): string | null {
  const value = object[key];
  return typeof value === "string" ? value : null;
}

function optionalString(object: JsonObject, key: string): string | null | undefined {
  return Object.hasOwn(object, key) ? readString(object, key) : undefined;
}

function asObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !isJsonArray(value) ? value : null;
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function hasExactKeys(
  object: JsonObject,
  expected: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(object);
  return (
    keys.length >= expected.length &&
    keys.length <= expected.length + optional.length &&
    expected.every((key) => Object.hasOwn(object, key)) &&
    keys.every((key) => expected.includes(key) || optional.includes(key))
  );
}

function sortedUnique(values: readonly string[]): string[] {
  const output: string[] = [];
  for (const value of values) {
    if (output.includes(value)) continue;
    let index = 0;
    while (index < output.length && (output[index] ?? "") < value) index += 1;
    output.splice(index, 0, value);
  }
  return output;
}

function requiredNumber(value: number | undefined): number {
  if (value === undefined) throw new Error("validated resource field is missing");
  return value;
}

function requiredString(value: string | null): string {
  if (value === null) throw new Error("validated manifest string is missing");
  return value;
}

function requiredValue<Value>(value: Value | null | undefined): Value {
  if (value === null || value === undefined) throw new Error("validated manifest value is missing");
  return value;
}

function requiredDefined<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("validated manifest value is missing");
  return value;
}

function invalidManifest(expected: string, received: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    "component.manifest",
    [expected],
    [received],
    "repair the closed Component manifest before startup",
  );
}

function invalidPolicy(expected: string, received: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    "component.policy",
    [expected],
    [received],
    "repair the host-owned policy before startup",
  );
}
