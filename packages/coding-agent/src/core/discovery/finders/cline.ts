/**
 * Cline capability finder. .clinerules (single markdown file or a *.md dir,
 * nearest ancestor wins, walk-up from cwd) are Cline's instruction files;
 * they are modeled as commands with format "rules" so a later lane can
 * surface or import them without pretending they are invocable slash
 * commands. Nothing else is scanned: Cline exposes no skills, MCP, tools,
 * hooks or extensions outside the project tree.
 */
import { join } from "node:path";
import { makeOrigin, type FinderContext } from "../context.ts";
import { tryStat, walkUpAncestors } from "../fs-utils.ts";
import { scanCommandsDir } from "../scanners.ts";
import { emptyScan, type DiscoveryScan } from "../types.ts";

export function findClineCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const origin = makeOrigin("cline", "project");
  for (const ancestor of walkUpAncestors(ctx.cwd)) {
    const file = join(ancestor, ".clinerules");
    if (tryStat(file)?.isFile()) {
      scan.commands.push({
        kind: "command",
        name: "clinerules",
        source: origin.source,
        scope: origin.scope,
        priority: origin.priority,
        path: file,
        format: "rules",
      });
      return scan;
    }
    if (tryStat(file)?.isDirectory()) {
      scan.commands.push(...scanCommandsDir(file, origin, ctx, { format: "rules" }));
      return scan;
    }
  }
  return scan;
}
