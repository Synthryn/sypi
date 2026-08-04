import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "../config.ts";
import { updateAtomicStateObject } from "./atomic-state.ts";

/** The profile selected when state has no valid active-profile entry. */
export const DEFAULT_PROFILE = "personal";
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

/** A profile name is a filename segment, never a path supplied to the loader. */
export function isProfileName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/u.test(value) && !value.includes("..");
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

/** Write one profile body atomically through the package state primitive. */
export function writeProfileDocument(
  agentDir: string,
  name: string,
  body: Readonly<Record<string, unknown>>,
): void {
  if (!isProfileName(name)) throw new Error(`invalid profile name ${JSON.stringify(name)}`);
  updateAtomicStateObject(join(agentDir, "profiles", `${name}.json`), () => ({ ...body }));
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

export type ScopedSettingsReader = (key: string) => Readonly<Record<string, unknown>> | undefined;

export type ScopedSettingsUpdater = (
  key: string,
  update: (
    current: Readonly<Record<string, unknown>> | undefined,
  ) => Readonly<Record<string, unknown>>,
) => Readonly<Record<string, unknown>>;

function freezeScopedSettings<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== "object" || value === null || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    freezeScopedSettings(Reflect.get(value, key), seen);
  }
  return Object.freeze(value);
}

export function createScopedSettingsReader(options: EffectiveProfileOptions): ScopedSettingsReader {
  return (key: string): Readonly<Record<string, unknown>> | undefined => {
    const block = readProfileBlock(options, key);
    return block === undefined ? undefined : freezeScopedSettings(structuredClone(block));
  };
}

/** Update one block in the active global profile without exposing sibling settings. */
export function createScopedSettingsUpdater(
  options: EffectiveProfileOptions,
): ScopedSettingsUpdater {
  return (key, update): Readonly<Record<string, unknown>> => {
    if (!/^[a-z][a-zA-Z0-9_-]{0,63}$/u.test(key)) {
      throw new Error(`invalid settings scope ${JSON.stringify(key)}`);
    }
    const name = resolveProfileName(options);
    const path = join(options.agentDir, "profiles", `${name}.json`);
    let result: Readonly<Record<string, unknown>> | undefined;
    updateAtomicStateObject(path, (raw) => {
      const body = raw ?? {};
      const current = isObject(body[key])
        ? freezeScopedSettings(structuredClone(body[key]))
        : undefined;
      const next = update(current);
      if (!isObject(next))
        throw new Error(`settings scope ${JSON.stringify(key)} must be an object`);
      result = freezeScopedSettings(structuredClone(next));
      return { ...body, [key]: structuredClone(next) };
    });
    if (result === undefined)
      throw new Error(`settings scope ${JSON.stringify(key)} was not updated`);
    return result;
  };
}

function positiveFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Resolve bash limits from the trusted effective profile without creating state. */
export function readBashTimeoutProfile(options: EffectiveProfileOptions): BashTimeoutProfile {
  const bashTimeout = readProfileBlock(options, "bashTimeout");
  const configuredMax = positiveFiniteNumber(bashTimeout?.["maxMs"]);
  const maxMs = Math.min(configuredMax ?? MAX_BASH_TIMEOUT_MS, MAX_BASH_TIMEOUT_MS);
  const configuredDefault = positiveFiniteNumber(bashTimeout?.["defaultMs"]);
  return {
    maxMs,
    defaultMs: Math.min(configuredDefault ?? DEFAULT_BASH_TIMEOUT_MS, maxMs),
  };
}

/** Read the trusted per-profile line threshold for structural code summaries. */
export function readStructuralSummaryThreshold(
  options: EffectiveProfileOptions,
): number | undefined {
  const threshold = readProfileBlock(options, "read")?.["structuralSummaryThreshold"];
  return typeof threshold === "number" && Number.isFinite(threshold) && threshold >= 1
    ? Math.floor(threshold)
    : undefined;
}

/** Read input filler-compression preference. ANSI stripping remains enabled. */
export function readInputFillerEnabled(options: EffectiveProfileOptions): boolean {
  return readProfileBlock(options, "inclean")?.["filler"] !== false;
}

/** Output prose rewriting is opt-in because persisted assistant text is user-visible state. */
export function readOutputCleanerEnabled(options: EffectiveProfileOptions): boolean {
  return readProfileBlock(options, "outclean")?.["prose"] === true;
}

/** Bash-output minimization is opt-in and project overrides remain trust-gated. */
export function readBashOutputMinimizerEnabled(options: EffectiveProfileOptions): boolean {
  return readProfileBlock(options, "bash")?.["minimizeOutput"] === true;
}

/** A gate over a set of names: `enabled` is a whitelist when present, else `disabled` subtracts. */
export interface ToggleGate {
  readonly enabled?: readonly string[];
  readonly disabled?: readonly string[];
}

export interface ExtensionGate {
  allows(path: string): boolean;
}

const OPEN_GATE: ExtensionGate = { allows: () => true };

function stringArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? value
    : undefined;
}

/**
 * Validate a raw `extensions` block into a gate, or undefined when no usable
 * gate is present. A block with only non-string entries yields undefined too,
 * so a malformed gate reads as open rather than misapplied.
 */
export function parseToggleGate(gate: unknown): ToggleGate | undefined {
  if (!isObject(gate)) return undefined;
  const enabled = stringArray(gate["enabled"]);
  const disabled = stringArray(gate["disabled"]);
  if (enabled === undefined && disabled === undefined) return undefined;
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(disabled !== undefined ? { disabled } : {}),
  };
}

/** Does a gate allow a name? Default (no gate / empty gate): yes. */
export function gateAllows(gate: ToggleGate | undefined, name: string): boolean {
  if (gate === undefined) return true;
  if (gate.enabled !== undefined) return gate.enabled.includes(name);
  if (gate.disabled !== undefined) return !gate.disabled.includes(name);
  return true;
}

/**
 * Return a gate with `name` explicitly turned on or off, preserving the gate's
 * mode: a whitelist gate edits `enabled`, otherwise `disabled` is edited.
 * Lists are sorted and deduplicated; persisted arrays stay canonical.
 */
export function setGateEntry(
  gate: ToggleGate | undefined,
  name: string,
  enabled: boolean,
): ToggleGate {
  if (gate?.enabled !== undefined) {
    const next = enabled
      ? [...new Set([...gate.enabled, name])].toSorted()
      : gate.enabled.filter((entry) => entry !== name);
    return { ...gate, enabled: next };
  }
  const disabled = new Set(gate?.disabled ?? []);
  if (enabled) disabled.delete(name);
  else disabled.add(name);
  return { ...gate, disabled: [...disabled].toSorted() };
}

function readToggleGate(options: EffectiveProfileOptions): ToggleGate | undefined {
  return parseToggleGate(readProfileBlock(options, "extensions"));
}

export function extensionGateName(path: string): string {
  const file = basename(path);
  const stem = file.slice(0, file.length - extname(file).length);
  return stem === "index" ? basename(dirname(path)) : stem;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isObject(value)) return undefined;
  const entries = Object.entries(value).filter((entry): entry is [string, string] => {
    const target = entry[1];
    return typeof target === "string" && target !== "";
  });
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

export interface CommandRules {
  readonly hidden: ReadonlySet<string>;
  readonly disabled: ReadonlySet<string>;
  readonly rename: ReadonlyMap<string, string>;
  readonly alias: ReadonlyMap<string, string>;
}

export interface NamedCommand {
  readonly name: string;
  readonly invocationName: string;
}

export function readCommandRules(options: EffectiveProfileOptions): CommandRules | undefined {
  const raw = readProfileBlock(options, "commands");
  if (raw === undefined) return undefined;
  const hidden = stringArray(raw["hidden"]);
  const disabled = stringArray(raw["disabled"]);
  const rename = stringRecord(raw["rename"]);
  const alias = stringRecord(raw["alias"]);
  if (hidden === undefined && disabled === undefined && rename === undefined && alias === undefined)
    return undefined;
  return {
    hidden: new Set(hidden ?? []),
    disabled: new Set(disabled ?? []),
    rename: new Map(Object.entries(rename ?? {})),
    alias: new Map(Object.entries(alias ?? {})),
  };
}

export function applyCommandRules<T extends NamedCommand>(
  commands: readonly T[],
  rules: CommandRules,
): T[] {
  const visible = commands.filter((command) => !rules.hidden.has(command.name));
  const taken = new Set(visible.map((command) => command.invocationName));
  const renamed = visible.map((command) => {
    const to = rules.rename.get(command.name);
    if (to === undefined || to === command.invocationName || taken.has(to)) return command;
    taken.delete(command.invocationName);
    taken.add(to);
    return { ...command, invocationName: to };
  });

  const byInvocation = new Map(renamed.map((command) => [command.invocationName, command]));
  const byName = new Map<string, T>();
  for (const command of renamed) if (!byName.has(command.name)) byName.set(command.name, command);

  const aliases: T[] = [];
  for (const [alias, target] of rules.alias) {
    if (taken.has(alias)) continue;
    const found = byInvocation.get(target) ?? byName.get(target);
    if (found === undefined) continue;
    taken.add(alias);
    aliases.push({ ...found, invocationName: alias });
  }
  return [...renamed, ...aliases];
}

export function readExtensionGate(options: EffectiveProfileOptions): ExtensionGate {
  const gate = readToggleGate(options);
  if (gate === undefined) return OPEN_GATE;
  const enabled = gate.enabled === undefined ? undefined : new Set(gate.enabled);
  const disabled = gate.disabled === undefined ? undefined : new Set(gate.disabled);
  return {
    allows(path: string): boolean {
      const name = extensionGateName(path);
      if (enabled !== undefined) return enabled.has(name);
      if (disabled !== undefined) return !disabled.has(name);
      return true;
    },
  };
}
