/**
 * Precedence resolution. Items are sorted priority desc (with deterministic
 * source/scope/name tie-breaks) and the first item per kind+name wins; the
 * rest are kept flagged shadowed so diagnostics and a later settings layer
 * can still see them. SyPi-native items never appear here because the module
 * never scans SyPi roots — their reserved priority (100) simply outranks
 * every external item when a later lane merges them.
 */
import { compareCapabilities } from "./priorities.ts";
import type { CapabilityBase, DiscoveryScan, HarnessSourceId } from "./types.ts";

export function dedupeCapabilities(scan: DiscoveryScan): DiscoveryScan {
  return {
    skills: dedupeKind(scan.skills),
    mcp: dedupeKind(scan.mcp),
    commands: dedupeKind(scan.commands),
    tools: dedupeKind(scan.tools),
    hooks: dedupeKind(scan.hooks),
    extensions: dedupeKind(scan.extensions),
    issues: [...scan.issues],
  };
}

function dedupeKind<T extends CapabilityBase>(items: readonly T[]): T[] {
  const sorted = items.toSorted(compareCapabilities);
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of sorted) {
    if (seen.has(item.name)) {
      result.push({ ...item, shadowed: true });
    } else {
      seen.add(item.name);
      result.push(item);
    }
  }
  return result;
}

/**
 * Restricts a scan to the enabled sources. Scope filtering is a settings-layer
 * concern (a later lane) and is not applied here. Shadowed flags are
 * preserved: when a source is disabled, its shadowed items may become the
 * effective winners, so callers that need winners should re-run
 * dedupeCapabilities on the filtered scan.
 */
export function filterEnabledSources(
  scan: DiscoveryScan,
  enabledSourceIds: readonly string[],
): DiscoveryScan {
  const enabled = new Set(enabledSourceIds);
  const keep = <T extends { readonly source: HarnessSourceId }>(items: readonly T[]): T[] =>
    items.filter((item) => enabled.has(item.source));
  return {
    skills: keep(scan.skills),
    mcp: keep(scan.mcp),
    commands: keep(scan.commands),
    tools: keep(scan.tools),
    hooks: keep(scan.hooks),
    extensions: keep(scan.extensions),
    issues: scan.issues.filter((issue) => enabled.has(issue.source)),
  };
}

export function discoveryIssueCount(scan: DiscoveryScan): number {
  return scan.issues.length;
}
