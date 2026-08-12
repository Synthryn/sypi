import { join } from "node:path";
import { updateAtomicStateObject } from "./atomic-state.ts";
import {
  extensionGateName,
  parseToggleGate,
  stringArray,
  type ExtensionGate,
  type ToggleGate,
} from "./profile-gates.ts";
import {
  DEFAULT_BASH_TIMEOUT_MS,
  MAX_BASH_TIMEOUT_MS,
  readProfileBlock,
  resolveProfileName,
  type BashTimeoutProfile,
  type EffectiveProfileOptions,
} from "./profile.ts";

export type ScopedSettingsReader = (key: string) => Readonly<Record<string, unknown>> | undefined;

export type ScopedSettingsUpdater = (
  key: string,
  update: (
    current: Readonly<Record<string, unknown>> | undefined,
  ) => Readonly<Record<string, unknown>>,
) => Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function freezeScopedSettings<T>(value: T, seen = new WeakSet()): T {
  if (typeof value !== "object" || value === null || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) freezeScopedSettings(Reflect.get(value, key), seen);
  return Object.freeze(value);
}

export function createScopedSettingsReader(options: EffectiveProfileOptions): ScopedSettingsReader {
  return (key) => {
    const block = readProfileBlock(options, key);
    return block === undefined ? undefined : freezeScopedSettings(structuredClone(block));
  };
}

/** Update one block in the active global profile without exposing sibling settings. */
export function createScopedSettingsUpdater(
  options: EffectiveProfileOptions,
): ScopedSettingsUpdater {
  return (key, update) => {
    if (!/^[a-z][a-zA-Z0-9_-]{0,63}$/u.test(key))
      throw new Error(`invalid settings scope ${JSON.stringify(key)}`);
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

export function readBashTimeoutProfile(options: EffectiveProfileOptions): BashTimeoutProfile {
  const bashTimeout = readProfileBlock(options, "bashTimeout");
  const maxMs = Math.min(
    positiveFiniteNumber(bashTimeout?.["maxMs"]) ?? MAX_BASH_TIMEOUT_MS,
    MAX_BASH_TIMEOUT_MS,
  );
  return {
    maxMs,
    defaultMs: Math.min(
      positiveFiniteNumber(bashTimeout?.["defaultMs"]) ?? DEFAULT_BASH_TIMEOUT_MS,
      maxMs,
    ),
  };
}

export function readStructuralSummaryThreshold(
  options: EffectiveProfileOptions,
): number | undefined {
  const threshold = readProfileBlock(options, "read")?.["structuralSummaryThreshold"];
  return typeof threshold === "number" && Number.isFinite(threshold) && threshold >= 1
    ? Math.floor(threshold)
    : undefined;
}

export function readInputFillerEnabled(options: EffectiveProfileOptions): boolean {
  return readProfileBlock(options, "inclean")?.["filler"] !== false;
}

export function readOutputCleanerEnabled(options: EffectiveProfileOptions): boolean {
  return readProfileBlock(options, "outclean")?.["prose"] === true;
}

export function readBashOutputMinimizerEnabled(options: EffectiveProfileOptions): boolean {
  return readProfileBlock(options, "bash")?.["minimizeOutput"] === true;
}

const OPEN_GATE: ExtensionGate = { allows: () => true };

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
  const raw = readProfileBlock(options, "extensions");
  const gate: ToggleGate | undefined = parseToggleGate(raw);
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
