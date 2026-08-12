import { join } from "node:path";
import {
  isProfileName,
  listProfileNames,
  readProfileDocument,
  writeProfileDocument,
} from "./profile.ts";

const SENSITIVE_KEY =
  /(?:credential|token|secret|password|passphrase|api[-_]?key|private[-_]?key|access[-_]?key|authorization|oauth|cookie|\bauth\b)/iu;
const LIVE_STATE_KEY =
  /^(?:session|runtime|live|process|socket|connection|childProcess)(?:$|[-_.A-Z]|id$|data$|state$)|^pid$/iu;

export interface ProfileCloneMetadata {
  readonly name: string;
  readonly path: string;
}

export interface ProfileCloneResult {
  readonly source: ProfileCloneMetadata;
  readonly target: ProfileCloneMetadata;
  readonly copiedKeys: readonly string[];
  readonly omittedKeys: readonly string[];
}

interface SanitizedObject {
  readonly value: Record<string, unknown>;
  readonly omittedKeys: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOmittedKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || LIVE_STATE_KEY.test(key);
}

function sanitizeValue(value: unknown, path: string, omittedKeys: string[]): unknown {
  if (Array.isArray(value)) {
    return value.map((entry, index) => sanitizeValue(entry, `${path}[${index}]`, omittedKeys));
  }
  if (!isObject(value)) return value;

  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const childPath = path === "" ? key : `${path}.${key}`;
    if (isOmittedKey(key)) {
      omittedKeys.push(childPath);
      continue;
    }
    output[key] = sanitizeValue(child, childPath, omittedKeys);
  }
  return output;
}

function sanitizeProfile(body: Readonly<Record<string, unknown>>): SanitizedObject {
  const omittedKeys: string[] = [];
  const value = sanitizeValue(body, "", omittedKeys);
  if (!isObject(value)) throw new Error("profile: source document must be an object");
  return { value, omittedKeys };
}

/** Sanitize an already-resolved body before writing it as a new profile. */
export function cloneProfileBody(
  agentDir: string,
  sourceName: string,
  targetName: string,
  body: Readonly<Record<string, unknown>>,
): ProfileCloneResult {
  if (!isProfileName(sourceName))
    throw new Error(`profile: invalid source profile name ${JSON.stringify(sourceName)}`);
  if (!isProfileName(targetName))
    throw new Error(`profile: invalid target profile name ${JSON.stringify(targetName)}`);

  const storedNames = listProfileNames(agentDir);
  if (storedNames.includes(targetName))
    throw new Error(`profile: target profile ${JSON.stringify(targetName)} already exists`);

  const sanitized = sanitizeProfile(body);
  writeProfileDocument(agentDir, targetName, sanitized.value);
  return {
    source: { name: sourceName, path: profilePath(agentDir, sourceName) },
    target: { name: targetName, path: profilePath(agentDir, targetName) },
    copiedKeys: Object.keys(sanitized.value).toSorted(),
    omittedKeys: sanitized.omittedKeys.toSorted(),
  };
}

function profilePath(agentDir: string, name: string): string {
  return join(agentDir, "profiles", `${name}.json`);
}

/** Clone a stored profile without carrying secrets or live runtime state forward. */
export function cloneProfile(
  agentDir: string,
  sourceName: string,
  targetName: string,
): ProfileCloneResult {
  if (!isProfileName(sourceName))
    throw new Error(`profile: invalid source profile name ${JSON.stringify(sourceName)}`);
  if (!isProfileName(targetName))
    throw new Error(`profile: invalid target profile name ${JSON.stringify(targetName)}`);

  const source = readProfileDocument(agentDir, sourceName);
  if (source === undefined)
    throw new Error(`profile: source profile ${JSON.stringify(sourceName)} is missing or invalid`);
  return cloneProfileBody(agentDir, sourceName, targetName, source);
}
