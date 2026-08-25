/**
 * Credential-blind filesystem contract for profile-scoped model auth.
 *
 * This module derives locations only. It never reads auth files or exposes
 * credential values, which keeps callers explicit about any later migration.
 */
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isProfileName } from "./profile.ts";

const PROFILE_DIRECTORY = "profiles";

export interface LegacyAuthPaths {
  readonly authPath: string;
  readonly modelsPath: string;
}

export interface ProfileAuthPaths extends LegacyAuthPaths {
  readonly credentialNamespace: string;
  readonly profileDir: string;
}

function canonicalAgentDir(agentDir: string): string {
  if (agentDir.trim() === "" || !isAbsolute(agentDir)) {
    throw new Error(
      `profile auth requires an absolute agent directory, got ${JSON.stringify(agentDir)}`,
    );
  }
  return resolve(agentDir);
}

function validatedProfileName(profileName: string): string {
  if (!isProfileName(profileName)) {
    throw new Error(`invalid profile name ${JSON.stringify(profileName)}`);
  }
  return profileName;
}

function profileDirectory(agentDir: string, profileName: string): string {
  const directory = resolve(agentDir, PROFILE_DIRECTORY, profileName);
  const contained = relative(agentDir, directory);
  if (
    contained === "" ||
    contained === ".." ||
    contained.startsWith(`..${sep}`) ||
    isAbsolute(contained)
  ) {
    throw new Error("profile auth path must stay below the agent directory");
  }
  return directory;
}

/**
 * Stable opaque namespace for profile-owned credentials. The namespace is
 * derived from profile metadata only; it contains no credential material.
 */
export function profileCredentialNamespace(profileName: string): string {
  const name = validatedProfileName(profileName);
  const digest = createHash("sha256").update(name, "utf8").digest("hex");
  return `sypi.profile.${digest}`;
}

/** Profile-owned auth and models paths; deriving them performs no I/O. */
export function profileAuthPaths(agentDir: string, profileName: string): ProfileAuthPaths {
  const root = canonicalAgentDir(agentDir);
  const name = validatedProfileName(profileName);
  const profileDir = profileDirectory(root, name);
  return {
    credentialNamespace: profileCredentialNamespace(name),
    profileDir,
    authPath: join(profileDir, "auth.json"),
    modelsPath: join(profileDir, "models.json"),
  };
}

/**
 * Existing global auth and models locations, retained solely for an explicit
 * migration path. New profile-aware callers should use {@link profileAuthPaths}.
 */
export function legacyAuthPaths(agentDir: string): LegacyAuthPaths {
  const root = canonicalAgentDir(agentDir);
  return {
    authPath: join(root, "auth.json"),
    modelsPath: join(root, "models.json"),
  };
}
