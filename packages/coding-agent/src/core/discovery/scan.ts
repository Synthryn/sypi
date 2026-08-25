/**
 * Discovery orchestration: runs every per-harness finder over one resolved
 * context and merges the results, each kind ordered by priority desc
 * (pre-dedupe). Pure and read-only; all diagnostics land in scan.issues.
 */
import { makeFinderContext } from "./context.ts";
import { dedupeCapabilities } from "./dedupe.ts";
import { findClaudeCapabilities } from "./finders/claude.ts";
import { findClineCapabilities } from "./finders/cline.ts";
import { findCodexCapabilities } from "./finders/codex.ts";
import { findCopilotCapabilities } from "./finders/copilot.ts";
import { findCursorCapabilities } from "./finders/cursor.ts";
import { findGeminiCapabilities } from "./finders/gemini.ts";
import { findMcpJsonCapabilities } from "./finders/mcp-json.ts";
import { findOpencodeCapabilities } from "./finders/opencode.ts";
import { findVscodeCapabilities } from "./finders/vscode.ts";
import { findWindsurfCapabilities } from "./finders/windsurf.ts";
import { compareCapabilities } from "./priorities.ts";
import { emptyScan, type DiscoveryScan, type ScanOptions } from "./types.ts";

export function scanExternalCapabilities(options: ScanOptions): DiscoveryScan {
  const ctx = makeFinderContext(options);
  const parts = [
    findClaudeCapabilities(ctx),
    findCodexCapabilities(ctx),
    findGeminiCapabilities(ctx),
    findOpencodeCapabilities(ctx),
    findCursorCapabilities(ctx),
    findWindsurfCapabilities(ctx),
    findClineCapabilities(ctx),
    findCopilotCapabilities(ctx),
    findVscodeCapabilities(ctx),
    findMcpJsonCapabilities(ctx),
  ];
  const merged = mergeScans(parts);
  // Finders record diagnostics on the shared context; surface them once.
  merged.issues.push(...ctx.issues);
  return merged;
}

function mergeScans(parts: readonly DiscoveryScan[]): DiscoveryScan {
  const merged = emptyScan();
  for (const part of parts) {
    merged.skills.push(...part.skills);
    merged.mcp.push(...part.mcp);
    merged.commands.push(...part.commands);
    merged.tools.push(...part.tools);
    merged.hooks.push(...part.hooks);
    merged.extensions.push(...part.extensions);
    merged.issues.push(...part.issues);
  }
  merged.skills.sort(compareCapabilities);
  merged.mcp.sort(compareCapabilities);
  merged.commands.sort(compareCapabilities);
  merged.tools.sort(compareCapabilities);
  merged.hooks.sort(compareCapabilities);
  merged.extensions.sort(compareCapabilities);
  return merged;
}

/** Scan + precedence resolution in one call. */
export function resolveCapabilities(scan: DiscoveryScan): DiscoveryScan {
  return dedupeCapabilities(scan);
}
