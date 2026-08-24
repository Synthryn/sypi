import { type ResourceProfile, validateContractValue } from "@sytui/spec";

/**
 * Resource limits that the terminal application can enforce at this boundary.
 *
 * Runtime, extension, and persistence budgets belong to their owning hosts;
 * accepting them here would make a profile look stronger than the terminal
 * runner can prove. The terminal runner owns only encoded output budgets.
 */
export interface TerminalResourceProfile {
  readonly profileId: string;
  readonly revision: "0.1";
  readonly outputBytes: number;
  readonly terminalOperations: number;
  readonly writeBoundaries: number;
}

const DEFAULT_TERMINAL_RESOURCE_PROFILE: ResourceProfile = Object.freeze({
  profileId: "sytui.default",
  revision: "0.1",
  memoryBytes: 16_777_216,
  stackBytes: 1_048_576,
  executionMicros: 1_000_000,
  hostCallMicros: 100_000,
  messageBytes: 4_194_304,
  sceneNodes: 4_096,
  sceneDepth: 256,
  pendingTasks: 64,
  eventsPerSecond: 1_000,
  outputBytes: 4_194_304,
  terminalOperations: 65_536,
  writeBoundaries: 16_384,
  persistentStateBytes: 0,
  restartsPerMinute: 10,
});

/** Add host-owned defaults before a transaction is assembled or validated. */
export function normalizeTerminalResourceProfile(
  profile: TerminalResourceProfile,
): ResourceProfile {
  return Object.freeze({
    ...DEFAULT_TERMINAL_RESOURCE_PROFILE,
    profileId: profile.profileId,
    revision: profile.revision,
    outputBytes: profile.outputBytes,
    terminalOperations: profile.terminalOperations,
    writeBoundaries: profile.writeBoundaries,
  });
}

/** Validate a normalized profile at the host boundary. */
export function isValidTerminalResourceProfile(profile: TerminalResourceProfile): boolean {
  return validateContractValue("ResourceProfile", normalizeTerminalResourceProfile(profile)).ok;
}
