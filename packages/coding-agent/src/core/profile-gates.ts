import { basename, dirname, extname } from "node:path";

/** A gate over a set of names: `enabled` is a whitelist when present, else `disabled` subtracts. */
export interface ToggleGate {
  readonly enabled?: readonly string[];
  readonly disabled?: readonly string[];
}

export interface ExtensionGate {
  allows(path: string): boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringArray(value: unknown): readonly string[] | undefined {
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

/** Derive the extension's gate name from its index file or standalone filename. */
export function extensionGateName(path: string): string {
  const file = basename(path);
  const stem = file.slice(0, file.length - extname(file).length);
  return stem === "index" ? basename(dirname(path)) : stem;
}
