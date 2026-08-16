/**
 * Shared scan context: resolved inputs (cwd, homeDir, env), the env expander,
 * and the per-scan issue sink every finder appends to.
 */
import { makeEnvExpander } from "./env-expand.ts";
import { priorityFor } from "./priorities.ts";
import type {
  CapabilityOrigin,
  CapabilityScope,
  DiscoveryIssue,
  HarnessSourceId,
  ScanOptions,
} from "./types.ts";

export interface FinderContext {
  readonly cwd: string;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly issues: DiscoveryIssue[];
  readonly expand: (value: string) => string;
}

export function makeFinderContext(options: ScanOptions): FinderContext {
  const env = options.env ?? process.env;
  return {
    cwd: options.cwd,
    homeDir: options.homeDir,
    env,
    issues: [],
    expand: makeEnvExpander(env),
  };
}

export function makeOrigin(source: HarnessSourceId, scope: CapabilityScope): CapabilityOrigin {
  return { source, scope, priority: priorityFor(source, scope) };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
