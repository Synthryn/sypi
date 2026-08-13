import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "../config.ts";
import { updateAtomicStateObject } from "./atomic-state.ts";
import { DEFAULT_STARTER_PROFILE } from "./starter-profiles.ts";
export {
  extensionGateName,
  gateAllows,
  parseToggleGate,
  setGateEntry,
  type ExtensionGate,
  type ToggleGate,
} from "./profile-gates.ts";
export {
  applyCommandRules,
  createScopedSettingsReader,
  createScopedSettingsUpdater,
  readBashOutputMinimizerEnabled,
  readBashTimeoutProfile,
  readCommandRules,
  readExtensionGate,
  readInputFillerEnabled,
  readOutputCleanerEnabled,
  readStructuralSummaryThreshold,
  type CommandRules,
  type NamedCommand,
  type ScopedSettingsReader,
  type ScopedSettingsUpdater,
} from "./profile-readers.ts";

/** The profile selected when state has no valid active-profile entry. */
export const DEFAULT_PROFILE = DEFAULT_STARTER_PROFILE;
const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const PROFILE_PIN_FILE = "profile";
const PROJECT_PROFILE_FILE = "profile.json";

export interface EffectiveProfileOptions {
  readonly cwd: string;
  readonly agentDir: string;
  readonly projectTrusted: boolean;
  readonly readText?: ProfileTextReader;
}

export type ProfileTextReader = (path: string) => string;

export interface ProfileState {
  readonly activeProfile?: string;
}

export type ProfileStateFailureKind = "malformed" | "path" | "permission" | "shape" | "unreadable";

export interface ProfileStateWarning {
  readonly kind: ProfileStateFailureKind;
  readonly path: string;
  readonly message: string;
}

export interface ProfileStateRead {
  readonly state: ProfileState;
  readonly warning?: ProfileStateWarning;
}

export interface EffectiveProfile {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface EffectiveProfileWarning {
  readonly path: string;
  readonly message: string;
}

export interface EffectiveProfileRead {
  readonly profile: EffectiveProfile;
  readonly warning?: EffectiveProfileWarning;
}

export interface BashTimeoutProfile {
  readonly defaultMs: number;
  readonly maxMs: number;
}

export const DEFAULT_BASH_TIMEOUT_MS = 120_000;
export const MAX_BASH_TIMEOUT_MS = 600_000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const readTextFile: ProfileTextReader = (path) => readFileSync(path, "utf-8");
const lastActiveProfiles = new Map<string, string>();

function readJsonObject(
  path: string,
  readText: ProfileTextReader = readTextFile,
): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readText(path));
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function validProfileName(value: unknown): string | undefined {
  return typeof value === "string" && PROFILE_NAME_PATTERN.test(value) ? value : undefined;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function warningKind(error: unknown): ProfileStateFailureKind {
  const code = errorCode(error);
  if (code === "EACCES" || code === "EPERM") return "permission";
  if (code === "EISDIR" || code === "ENOTDIR") return "path";
  return "unreadable";
}

function recoveryMessage(
  kind: ProfileStateFailureKind,
  path: string,
  activeProfile: string | undefined,
): string {
  const retained =
    activeProfile === undefined
      ? "no active profile could be retained"
      : `keeping last active profile ${JSON.stringify(activeProfile)}, not resetting to default`;
  const recovery =
    kind === "permission"
      ? `restore read permission for ${path}`
      : kind === "path"
        ? `replace ${path} with a regular JSON file`
        : activeProfile === undefined
          ? `repair ${path} as a JSON object with an activeProfile string`
          : `repair ${path} or replace it with {"activeProfile":${JSON.stringify(activeProfile)}}`;
  return `profile: state.json ${kind} at ${path}; ${retained}; recovery: ${recovery}`;
}

function recoveredState(
  agentDir: string,
  kind: ProfileStateFailureKind,
  path: string,
): ProfileStateRead {
  const activeProfile = lastActiveProfiles.get(agentDir);
  return {
    state: activeProfile === undefined ? {} : { activeProfile },
    warning: { kind, path, message: recoveryMessage(kind, path, activeProfile) },
  };
}

export type ProfileChangeListener = (name: string) => void;

interface ProfileChangeSubscription {
  readonly options: EffectiveProfileOptions;
  readonly listener: ProfileChangeListener;
  lastName: string;
}

const profileChangeSubscriptions = new Set<ProfileChangeSubscription>();

function notifyProfileChanges(agentDir: string): void {
  const errors: unknown[] = [];
  for (const subscription of profileChangeSubscriptions) {
    if (subscription.options.agentDir !== agentDir) continue;
    const next = resolveProfileName(subscription.options);
    if (next === subscription.lastName) continue;
    subscription.lastName = next;
    try {
      subscription.listener(next);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, "profile change listener failed");
}

/** Read global profile selection without creating state, retaining a valid in-process selection on failure. */
export function readProfileStateWithWarning(
  agentDir: string,
  readText: ProfileTextReader = readTextFile,
): ProfileStateRead {
  const path = join(agentDir, "state.json");
  let text: string;
  try {
    text = readText(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT" && !lastActiveProfiles.has(agentDir)) return { state: {} };
    return recoveredState(agentDir, warningKind(error), path);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return recoveredState(agentDir, "malformed", path);
  }
  if (!isObject(parsed)) return recoveredState(agentDir, "shape", path);
  if (parsed["activeProfile"] === undefined) return { state: {} };
  const activeProfile = validProfileName(parsed["activeProfile"]);
  if (activeProfile === undefined) return recoveredState(agentDir, "shape", path);
  lastActiveProfiles.set(agentDir, activeProfile);
  return { state: { activeProfile } };
}

/** Read the global profile-selection state without creating product state. */
export function readProfileState(
  agentDir: string,
  readText: ProfileTextReader = readTextFile,
): ProfileState {
  return readProfileStateWithWarning(agentDir, readText).state;
}

function readProjectPin(options: EffectiveProfileOptions): string | undefined {
  if (!options.projectTrusted) return undefined;
  try {
    return validProfileName(
      (options.readText ?? readTextFile)(
        join(options.cwd, CONFIG_DIR_NAME, PROFILE_PIN_FILE),
      ).trim(),
    );
  } catch {
    return undefined;
  }
}

/** Read the trusted project pin without resolving the global fallback. */
export function readProjectProfileName(options: EffectiveProfileOptions): string | undefined {
  return readProjectPin(options);
}

/** Change an existing trusted project pin without creating one implicitly. */
export function setProjectProfileName(options: EffectiveProfileOptions, name: string): void {
  if (!options.projectTrusted) throw new Error("profile: project is not trusted");
  if (!isProfileName(name)) throw new Error(`invalid profile name ${JSON.stringify(name)}`);
  const profilePath = join(options.agentDir, "profiles", `${name}.json`);
  if (!existsSync(profilePath))
    throw new Error(`profile ${JSON.stringify(name)} does not exist at ${profilePath}`);
  const directory = join(options.cwd, CONFIG_DIR_NAME);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, PROFILE_PIN_FILE), `${name}\n`, "utf8");
}

/** Resolve the active name; project state is unreachable until trust is explicit. */
export function resolveProfileName(options: EffectiveProfileOptions): string {
  return (
    readProjectPin(options) ??
    readProfileState(options.agentDir, options.readText).activeProfile ??
    DEFAULT_PROFILE
  );
}

/** Resolve the active profile through the package's state and trust policy. */
export function resolveActiveProfileName(cwd: string, projectTrusted = false): string {
  return resolveProfileName({ cwd, agentDir: getAgentDir(), projectTrusted });
}

/** Subscribe to effective profile changes using the caller's fixed project-trust context. */
export function onProfileChange(
  options: EffectiveProfileOptions,
  listener: ProfileChangeListener,
): () => void {
  const subscription: ProfileChangeSubscription = {
    options: { ...options },
    listener,
    lastName: resolveProfileName(options),
  };
  profileChangeSubscriptions.add(subscription);
  return (): void => {
    profileChangeSubscriptions.delete(subscription);
  };
}

/** Re-evaluate subscriptions after an observed external state change. */
export function refreshProfileChanges(agentDir: string): void {
  notifyProfileChanges(agentDir);
}

/** Atomically switch the global profile and notify listeners whose effective profile changed. */
export function setActiveProfile(agentDir: string, name: string): void {
  const validName = validProfileName(name);
  if (validName === undefined) throw new Error(`invalid profile name ${JSON.stringify(name)}`);
  const path = join(agentDir, "profiles", `${validName}.json`);
  if (!existsSync(path))
    throw new Error(`profile ${JSON.stringify(validName)} does not exist at ${path}`);
  updateAtomicStateObject(join(agentDir, "state.json"), (state) => ({
    ...state,
    activeProfile: validName,
  }));
  lastActiveProfiles.set(agentDir, validName);
  notifyProfileChanges(agentDir);
}

/** A filename segment, never a path; every reader agrees with `setActiveProfile`. */
export function isProfileName(value: string): boolean {
  return validProfileName(value) !== undefined;
}

/** List valid profile documents without creating state. */
export function listProfileNames(agentDir: string): string[] {
  const directory = join(agentDir, "profiles");
  try {
    return readdirSync(directory)
      .filter((entry) => entry.endsWith(".json"))
      .map((entry) => entry.slice(0, -".json".length))
      .filter(isProfileName)
      .toSorted();
  } catch {
    return [];
  }
}

/** List stored profile names without exposing a private state-path implementation. */
export function listStoredProfileNames(): string[] {
  return listProfileNames(getAgentDir());
}

/** Read a profile's stored body for the Settings workspace. */
export function readProfileDocument(
  agentDir: string,
  name: string,
): Readonly<Record<string, unknown>> | undefined {
  if (!isProfileName(name)) return undefined;
  return readJsonObject(join(agentDir, "profiles", `${name}.json`));
}

/** Read a stored profile's raw text for an explicit repair flow. */
export function readProfileDocumentText(agentDir: string, name: string): string | undefined {
  if (!isProfileName(name)) return undefined;
  try {
    return readFileSync(join(agentDir, "profiles", `${name}.json`), "utf8");
  } catch {
    return undefined;
  }
}

/** Write one profile body atomically through the package state primitive. */
export function writeProfileDocument(
  agentDir: string,
  name: string,
  body: Readonly<Record<string, unknown>>,
): void {
  if (!isProfileName(name)) throw new Error(`invalid profile name ${JSON.stringify(name)}`);
  updateAtomicStateObject(join(agentDir, "profiles", `${name}.json`), () => ({ ...body }));
}

/** Rename a valid stored profile and keep the global selection coherent. */
export function renameProfileDocument(
  agentDir: string,
  sourceName: string,
  targetName: string,
): void {
  if (!isProfileName(sourceName))
    throw new Error(`invalid profile name ${JSON.stringify(sourceName)}`);
  if (!isProfileName(targetName))
    throw new Error(`invalid profile name ${JSON.stringify(targetName)}`);
  if (sourceName === targetName) return;
  const source = join(agentDir, "profiles", `${sourceName}.json`);
  const target = join(agentDir, "profiles", `${targetName}.json`);
  if (!existsSync(source))
    throw new Error(`profile ${JSON.stringify(sourceName)} does not exist at ${source}`);
  if (existsSync(target))
    throw new Error(`profile ${JSON.stringify(targetName)} already exists at ${target}`);
  renameSync(source, target);
  const state = readProfileState(agentDir);
  if (state.activeProfile !== sourceName) return;
  updateAtomicStateObject(join(agentDir, "state.json"), (current) => ({
    ...current,
    activeProfile: targetName,
  }));
  lastActiveProfiles.set(agentDir, targetName);
  notifyProfileChanges(agentDir);
}

/** Retire a profile through a timestamped sibling backup, never an unlink. */
export function retireProfileDocument(agentDir: string, name: string, stamp: string): string {
  if (!isProfileName(name)) throw new Error(`invalid profile name ${JSON.stringify(name)}`);
  const source = join(agentDir, "profiles", `${name}.json`);
  if (!existsSync(source))
    throw new Error(`profile ${JSON.stringify(name)} does not exist at ${source}`);
  const backup = `${source}.bak-${stamp}`;
  renameSync(source, backup);
  return backup;
}

/** Replace a malformed profile only after preserving its original as a backup. */
export function repairProfileDocument(
  agentDir: string,
  name: string,
  body: Readonly<Record<string, unknown>>,
  stamp: string,
): string {
  const source = join(agentDir, "profiles", `${name}.json`);
  const backup = retireProfileDocument(agentDir, name, stamp);
  try {
    writeProfileDocument(agentDir, name, body);
    return backup;
  } catch (error: unknown) {
    try {
      renameSync(backup, source);
    } catch (restoreError: unknown) {
      throw new Error(
        `profile: repair rollback failed after ${error instanceof Error ? error.message : String(error)}`,
        { cause: restoreError },
      );
    }
    throw new Error(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

function profileBody(
  agentDir: string,
  name: string,
  readText: ProfileTextReader | undefined,
): Record<string, unknown> {
  const body = readJsonObject(join(agentDir, "profiles", `${name}.json`), readText) ?? {};
  const cleaned = { ...body };
  delete cleaned["$schema"];
  delete cleaned["name"];
  return cleaned;
}

function mergeProfileBodies(
  base: Readonly<Record<string, unknown>>,
  override: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (key === "$schema" || key === "name") continue;
    const current = merged[key];
    if (key === "tools" || key === "subagentTools") {
      const requested = Array.isArray(value) ? value : [];
      merged[key] = Array.isArray(current)
        ? current.filter((tool) => requested.includes(tool))
        : requested;
      continue;
    }
    merged[key] = isObject(current) && isObject(value) ? { ...current, ...value } : value;
  }
  return merged;
}

function projectProfileWarning(path: string, reason: string): EffectiveProfileWarning {
  return {
    path,
    message: `profile: project override ignored at ${path}: ${reason}; repair or remove the file`,
  };
}

function readTrustedProjectProfile(options: EffectiveProfileOptions): {
  readonly body?: Record<string, unknown>;
  readonly warning?: EffectiveProfileWarning;
} {
  const path = join(options.cwd, CONFIG_DIR_NAME, PROJECT_PROFILE_FILE);
  let text: string;
  try {
    text = (options.readText ?? readTextFile)(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return {};
    return { warning: projectProfileWarning(path, warningKind(error)) };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed)
      ? { body: parsed }
      : { warning: projectProfileWarning(path, "expected a JSON object") };
  } catch {
    return { warning: projectProfileWarning(path, "invalid JSON") };
  }
}

/** Read the active global profile and its trusted project layer. */
export function resolveEffectiveProfile(options: EffectiveProfileOptions): EffectiveProfile {
  return resolveEffectiveProfileWithWarning(options).profile;
}

/**
 * Read the active global profile and trusted project layer, preserving an
 * actionable diagnostic when the trusted project layer cannot be used.
 */
export function resolveEffectiveProfileWithWarning(
  options: EffectiveProfileOptions,
): EffectiveProfileRead {
  const name = resolveProfileName(options);
  const global = profileBody(options.agentDir, name, options.readText);
  const profile: EffectiveProfile = { name, body: global };
  if (!options.projectTrusted) return { profile };
  const project = readTrustedProjectProfile(options);
  const effective =
    project.body === undefined ? profile : { name, body: mergeProfileBodies(global, project.body) };
  return project.warning === undefined
    ? { profile: effective }
    : { profile: effective, warning: project.warning };
}

/** Read one object-valued block from the trusted effective profile. */
export function readProfileBlock(
  options: EffectiveProfileOptions,
  key: string,
): Record<string, unknown> | undefined {
  const body = resolveEffectiveProfile(options).body;
  if (!Object.hasOwn(body, key)) return undefined;
  const block = body[key];
  return isObject(block) ? block : undefined;
}

/** Read the optional profile-owned active tool list; an empty list is intentional. */
export function readProfileToolNames(
  options: EffectiveProfileOptions,
): readonly string[] | undefined {
  return readProfileToolList(options, "tools");
}

/** Read the optional profile-owned upper bound for every newly launched subagent. */
export function readSubagentToolNames(
  options: EffectiveProfileOptions,
): readonly string[] | undefined {
  const body = resolveEffectiveProfile(options).body;
  if (!Object.hasOwn(body, "subagentTools")) return undefined;
  return readToolNames(body["subagentTools"]) ?? [];
}

function readProfileToolList(
  options: EffectiveProfileOptions,
  field: "tools" | "subagentTools",
): readonly string[] | undefined {
  return readToolNames(resolveEffectiveProfile(options).body[field]);
}

function readToolNames(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return [
    ...new Set(
      raw
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ""),
    ),
  ];
}
