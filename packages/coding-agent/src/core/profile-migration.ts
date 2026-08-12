import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { type JsonObject, readAtomicStateObject, updateAtomicStateObject } from "./atomic-state.ts";
import { isProfileName } from "./profile.ts";

const DOMAIN_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const MARKER_VERSION = 1;
const MARKER_KIND = "sypi-profile-state-migration";

export interface ProfileStateMigrationInput {
  readonly agentDir: string;
  readonly profileName: string;
  readonly domain: string;
  readonly legacyPath: string;
  readonly destinationPath: string;
}

export type ProfileStateMigrationStatus =
  | "ready"
  | "missing-source"
  | "already-migrated"
  | "destination-exists"
  | "resumable";

export interface ProfileStateMigrationPlan extends ProfileStateMigrationInput {
  readonly agentDir: string;
  readonly profileName: string;
  readonly domain: string;
  readonly legacyPath: string;
  readonly destinationPath: string;
  readonly markerPath: string;
  readonly sourceHash?: string;
  readonly status: ProfileStateMigrationStatus;
}

export interface ProfileMigrationResult {
  readonly status: "migrated" | "already-migrated";
  readonly destinationPath: string;
  readonly markerPath: string;
}

interface MigrationMarker extends JsonObject {
  readonly version: typeof MARKER_VERSION;
  readonly kind: typeof MARKER_KIND;
  readonly phase: "prepared" | "completed";
  readonly agentDir: string;
  readonly profileName: string;
  readonly domain: string;
  readonly legacyPath: string;
  readonly destinationPath: string;
  readonly sourceHash: string;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCredentialShapedDomain(domain: string): boolean {
  return /(?:auth|credential|secret|token|password|passwd|api[-_.]?key|access[-_.]?key|login|oauth|keyring)/i.test(
    domain,
  );
}

function assertAbsolutePath(path: string, label: string): string {
  if (!isAbsolute(path) || resolve(path) !== path)
    throw new Error(
      `invalid ${label} ${JSON.stringify(path)}: expected a normalized absolute path`,
    );
  return path;
}

function assertContained(path: string, root: string, label: string): void {
  const child = relative(root, path);
  if (child === "" || child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child))
    throw new Error(`invalid ${label} ${JSON.stringify(path)}: outside profile namespace`);
}

function sourceBytes(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch (error) {
    if (isNodeError(error, "ENOENT"))
      throw new Error(`profile migration source does not exist: ${path}`, { cause: error });
    throw error;
  }
}

function isNodeError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function sourceHash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function markerPath(destinationPath: string): string {
  return `${destinationPath}.sypi-migration.json`;
}

function markerMatches(
  value: unknown,
  plan: ProfileStateMigrationInput & { readonly markerPath: string },
): value is MigrationMarker {
  if (!isJsonObject(value)) return false;
  return (
    value["version"] === MARKER_VERSION &&
    value["kind"] === MARKER_KIND &&
    (value["phase"] === "prepared" || value["phase"] === "completed") &&
    value["agentDir"] === plan.agentDir &&
    value["profileName"] === plan.profileName &&
    value["domain"] === plan.domain &&
    value["legacyPath"] === plan.legacyPath &&
    value["destinationPath"] === plan.destinationPath &&
    typeof value["sourceHash"] === "string"
  );
}

function markerValue(
  plan: ProfileStateMigrationPlan,
  phase: MigrationMarker["phase"],
): MigrationMarker {
  if (plan.sourceHash === undefined) throw new Error("profile migration plan has no source hash");
  return {
    version: MARKER_VERSION,
    kind: MARKER_KIND,
    phase,
    agentDir: plan.agentDir,
    profileName: plan.profileName,
    domain: plan.domain,
    legacyPath: plan.legacyPath,
    destinationPath: plan.destinationPath,
    sourceHash: plan.sourceHash,
  };
}

function validateInput(input: ProfileStateMigrationInput): ProfileStateMigrationPlan {
  const agentDir = assertAbsolutePath(input.agentDir, "agent directory");
  if (!isProfileName(input.profileName))
    throw new Error(`invalid profile name ${JSON.stringify(input.profileName)}`);
  if (!DOMAIN_PATTERN.test(input.domain))
    throw new Error(`invalid profile state domain ${JSON.stringify(input.domain)}`);
  if (isCredentialShapedDomain(input.domain))
    throw new Error(
      `profile state migration refuses credential-shaped domain ${JSON.stringify(input.domain)}`,
    );

  const legacyPath = assertAbsolutePath(input.legacyPath, "legacy state path");
  const destinationPath = assertAbsolutePath(input.destinationPath, "profile state destination");
  const profileRoot = join(agentDir, "profiles", input.profileName);
  assertContained(destinationPath, profileRoot, "profile state destination");
  if (destinationPath === legacyPath)
    throw new Error("profile state migration source and destination must differ");

  const marker = markerPath(destinationPath);
  assertContained(marker, profileRoot, "profile state migration marker");
  return {
    ...input,
    agentDir,
    legacyPath,
    destinationPath,
    markerPath: marker,
    status: "ready",
  };
}

export function planProfileStateMigration(
  input: ProfileStateMigrationInput,
): ProfileStateMigrationPlan {
  const base = validateInput(input);
  const marker = readAtomicStateObject(base.markerPath);
  if (marker !== undefined && !markerMatches(marker, base))
    throw new Error(`invalid profile state migration marker ${base.markerPath}`);

  if (marker !== undefined) {
    if (marker.phase === "completed") {
      if (!existsSync(base.destinationPath))
        throw new Error(`profile migration marker has no destination: ${base.destinationPath}`);
      return { ...base, status: "already-migrated" };
    }
    const bytes = sourceBytes(base.legacyPath);
    const hash = sourceHash(bytes);
    if (marker.sourceHash !== hash)
      throw new Error(
        `profile migration source changed after marker was created: ${base.legacyPath}`,
      );
    return { ...base, sourceHash: hash, status: "resumable" };
  }

  if (!existsSync(base.legacyPath)) return { ...base, status: "missing-source" };
  const bytes = sourceBytes(base.legacyPath);
  readAtomicStateObject(base.legacyPath);
  return {
    ...base,
    sourceHash: sourceHash(bytes),
    status: existsSync(base.destinationPath) ? "destination-exists" : "ready",
  };
}

export function applyProfileStateMigration(
  plan: ProfileStateMigrationPlan,
): ProfileMigrationResult {
  const current = planProfileStateMigration(plan);
  if (current.status === "already-migrated")
    return {
      status: "already-migrated",
      destinationPath: current.destinationPath,
      markerPath: current.markerPath,
    };
  if (current.status === "missing-source")
    throw new Error(`profile migration source does not exist: ${current.legacyPath}`);
  if (current.status === "destination-exists")
    throw new Error(
      `profile migration refuses to overwrite destination: ${current.destinationPath}`,
    );
  if (current.sourceHash === undefined)
    throw new Error("profile migration plan has no source hash");

  const document = readAtomicStateObject(current.legacyPath);
  if (document === undefined)
    throw new Error(`profile migration source does not exist: ${current.legacyPath}`);
  updateAtomicStateObject(current.markerPath, (existing) => {
    if (existing === undefined) return markerValue(current, "prepared");
    if (!markerMatches(existing, current))
      throw new Error(`invalid profile state migration marker ${current.markerPath}`);
    return existing;
  });

  updateAtomicStateObject(current.destinationPath, (existing) => {
    if (existing !== undefined) {
      if (!isJsonObject(existing))
        throw new Error(`invalid profile state destination ${current.destinationPath}`);
      if (JSON.stringify(existing) !== JSON.stringify(document))
        throw new Error(
          `profile migration refuses to overwrite destination: ${current.destinationPath}`,
        );
      return existing;
    }
    return document;
  });

  updateAtomicStateObject(current.markerPath, (existing) => {
    if (!markerMatches(existing, current))
      throw new Error(`invalid profile state migration marker ${current.markerPath}`);
    return markerValue(current, "completed");
  });
  return {
    status: "migrated",
    destinationPath: current.destinationPath,
    markerPath: current.markerPath,
  };
}
