/**
 * Public gate-edit API for the profile `extensions` gate. Read and write the
 * active profile's gate by name, persisting through the profile-document
 * primitives. Semantics mirror the root profile gate: a whitelist gate
 * (`enabled` present) edits `enabled`, otherwise `disabled` is edited, and
 * persisted lists stay sorted.
 */
import { getAgentDir } from "../config.ts";
import {
  gateAllows as allowsGate,
  parseToggleGate,
  readProfileDocument,
  resolveActiveProfileName,
  resolveEffectiveProfile,
  setGateEntry as updateGateEntry,
  writeProfileDocument,
  type ToggleGate,
} from "./profile.ts";

export type { ToggleGate } from "./profile.ts";

/** What a gate edit does to a name. */
export type GateAction = "allow" | "deny" | "clear";

export interface GateEditOptions {
  /** Directory used to resolve a trusted project pin; defaults to the process cwd. */
  readonly cwd?: string;
  /** Honor a trusted project pin and `.sypi/profile.json` override when true. */
  readonly projectTrusted?: boolean;
}

function resolveGateOptions(options: GateEditOptions): Required<GateEditOptions> {
  return {
    cwd: options.cwd ?? process.cwd(),
    projectTrusted: options.projectTrusted ?? false,
  };
}

/**
 * Does the active profile's extension gate allow `name`? No gate reads as
 * yes, matching the load path; a trusted project override layer applies only
 * when `projectTrusted` is set.
 */
export function gateAllows(name: string, options: GateEditOptions = {}): boolean {
  const resolved = resolveGateOptions(options);
  const effective = resolveEffectiveProfile({
    cwd: resolved.cwd,
    agentDir: getAgentDir(),
    projectTrusted: resolved.projectTrusted,
  });
  return allowsGate(parseToggleGate(effective.body["extensions"]), name);
}

/**
 * Persist a gate edit to the active global profile and return the new gate.
 *
 * - `allow`: a whitelist gate adds the name; a blacklist gate clears it.
 * - `deny`: a whitelist gate clears the name; a blacklist gate adds it.
 * - `clear`: removes the name from whichever list the gate uses (the sypi-ext
 *   "forget" behavior — whitelist removal, or blacklist removal on a blacklist).
 *
 * The profile file is created when absent; sibling fields are preserved.
 */
export function setGateEntry(
  name: string,
  action: GateAction,
  options: GateEditOptions = {},
): ToggleGate {
  const resolved = resolveGateOptions(options);
  const agentDir = getAgentDir();
  const profileName = resolveActiveProfileName(resolved.cwd, resolved.projectTrusted);
  const body = readProfileDocument(agentDir, profileName);
  const gate = body === undefined ? undefined : parseToggleGate(body["extensions"]);
  const enabled =
    action === "allow" ? true : action === "deny" ? false : gate?.enabled === undefined;
  const next = updateGateEntry(gate, name, enabled);
  writeProfileDocument(agentDir, profileName, { ...body, extensions: next });
  return next;
}
