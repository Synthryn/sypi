import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isProfileName, resolveEffectiveProfile, type EffectiveProfileOptions } from "./profile.ts";

export interface ProfileNamespacePaths {
  readonly permissions: string;
  readonly sessions: string;
  readonly memory: string;
  readonly scratch: string;
  readonly cache: string;
}

/** Non-secret identity carried across runtime and subagent boundaries. */
export interface ProfileIdentity {
  readonly name: string;
  readonly revision: string;
  readonly runtimeGeneration: number;
}

/** Immutable trust-aware profile state captured for one runtime generation. */
export interface ProfileContext {
  readonly profileName: string;
  readonly profileId: string;
  readonly revision: string;
  readonly cwd: string;
  readonly projectTrusted: boolean;
  readonly stateRoot: string;
  readonly namespaces: ProfileNamespacePaths;
  readonly credentialNamespace: string;
  readonly runtimeGeneration: number;
  readonly effectiveProfile: Readonly<Record<string, unknown>>;
}

export interface CreateProfileContextOptions extends EffectiveProfileOptions {
  readonly runtimeGeneration: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encodedPrimitive(value: string | number | boolean | null): string {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("effective profile contains a non-JSON value");
  return encoded;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return encodedPrimitive(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("effective profile contains a non-finite number");
    return encodedPrimitive(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    const fields = Object.keys(value)
      .toSorted()
      .map((key) => `${encodedPrimitive(key)}:${canonicalJson(value[key])}`);
    return `{${fields.join(",")}}`;
  }
  throw new Error("effective profile contains a non-JSON value");
}

function freezeDeep<T>(value: T, seen = new WeakSet()): T {
  if (typeof value !== "object" || value === null || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) freezeDeep(Reflect.get(value, key), seen);
  return Object.freeze(value);
}

/** Resolve a profile's state root without reading or creating filesystem state. */
export function profileStateRoot(agentDir: string, profileName: string): string {
  if (!isProfileName(profileName)) {
    throw new Error(`invalid profile name ${JSON.stringify(profileName)}`);
  }
  const profilesRoot = resolve(agentDir, "profiles");
  const stateRoot = resolve(profilesRoot, profileName);
  const stateRelative = relative(profilesRoot, stateRoot);
  if (
    stateRelative === "" ||
    stateRelative === ".." ||
    stateRelative.startsWith(`..${sep}`) ||
    isAbsolute(stateRelative)
  ) {
    throw new Error("profile state root must stay below the profiles directory");
  }
  return stateRoot;
}

function namespacePaths(stateRoot: string): ProfileNamespacePaths {
  return {
    permissions: join(stateRoot, "permissions"),
    sessions: join(stateRoot, "sessions"),
    memory: join(stateRoot, "memory"),
    scratch: join(stateRoot, "scratch"),
    cache: join(stateRoot, "cache"),
  };
}

function assertRuntimeGeneration(generation: number): void {
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new Error("profile runtime generation must be a non-negative safe integer");
  }
}

/** Capture one deterministic profile snapshot through the existing trust-aware resolver. */
export function createProfileContext(options: CreateProfileContextOptions): ProfileContext {
  assertRuntimeGeneration(options.runtimeGeneration);
  const resolvedProfile = resolveEffectiveProfile(options);
  if (!isProfileName(resolvedProfile.name)) {
    throw new Error(`invalid profile name ${JSON.stringify(resolvedProfile.name)}`);
  }
  const stateRoot = profileStateRoot(options.agentDir, resolvedProfile.name);
  const effectiveProfile = structuredClone(resolvedProfile.body);
  const revision = createHash("sha256")
    .update(canonicalJson({ name: resolvedProfile.name, body: effectiveProfile }))
    .digest("hex");

  return freezeDeep({
    profileName: resolvedProfile.name,
    profileId: resolvedProfile.name,
    revision,
    cwd: resolve(options.cwd),
    projectTrusted: options.projectTrusted,
    stateRoot,
    namespaces: namespacePaths(stateRoot),
    credentialNamespace: `profile:${resolvedProfile.name}`,
    runtimeGeneration: options.runtimeGeneration,
    effectiveProfile,
  });
}
