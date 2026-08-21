import {
  contractSuccess,
  normalizeJsonValue,
  parseJsonStrict,
  serializeCanonicalJson,
  sha256Text,
  type ContractResult,
} from "@sytui/spec";
import type {
  DeclarativeLoaderOptions,
  DeclarativeManifest,
  DeclarativePackageResources,
  LoadedDeclarativePackage,
} from "./declarative-types.ts";
import { failure, malformed } from "./declarative-errors.ts";
import { parseLoaderOptions, validateHostPolicy } from "./declarative-host.ts";
import { parseManifest, parseResources, parseSource } from "./declarative-parse.ts";
import { asObject, hasExactKeys, safeValue } from "./declarative-values.ts";

export type * from "./declarative-types.ts";
export { DEFAULT_DECLARATIVE_PACKAGE_LIMITS } from "./declarative-limits.ts";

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
