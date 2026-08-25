/**
 * Claude Code capability finder. User scope reads ~/.claude (or
 * CLAUDE_CONFIG_DIR) plus ~/.claude.json; project scope walks up from cwd to
 * the nearest ancestor holding a .claude dir. MCP configs are first-config
 * wins per scope: user ~/.claude.json over ~/.claude/mcp.json, project
 * .claude/.mcp.json over .claude/mcp.json.
 */
import { join } from "node:path";
import { makeOrigin, type FinderContext } from "../context.ts";
import { findProjectDir, firstExisting, maybeJoin } from "../fs-utils.ts";
import {
  scanCommandsDir,
  scanExtensionDir,
  scanHooksDir,
  scanMcpServersFile,
  scanSkillsDir,
  scanToolsDir,
} from "../scanners.ts";
import { emptyScan, type DiscoveryScan } from "../types.ts";

export function findClaudeCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const userDir = ctx.env["CLAUDE_CONFIG_DIR"] ?? join(ctx.homeDir, ".claude");
  const projectDir = findProjectDir(ctx.cwd, ".claude");
  const userOrigin = makeOrigin("claude", "user");
  const projectOrigin = makeOrigin("claude", "project");

  scan.skills.push(...scanSkillsDir(join(userDir, "skills"), userOrigin, ctx));
  scan.skills.push(...scanSkillsDir(maybeJoin(projectDir, "skills"), projectOrigin, ctx));

  scan.mcp.push(
    ...scanMcpServersFile(
      firstExisting([join(ctx.homeDir, ".claude.json"), join(userDir, "mcp.json")]),
      userOrigin,
      ctx,
      {},
    ),
  );
  scan.mcp.push(
    ...scanMcpServersFile(
      firstExisting([maybeJoin(projectDir, ".mcp.json"), maybeJoin(projectDir, "mcp.json")]),
      projectOrigin,
      ctx,
      {},
    ),
  );

  scan.commands.push(
    ...scanCommandsDir(join(userDir, "commands"), userOrigin, ctx, { nested: true }),
  );
  scan.commands.push(
    ...scanCommandsDir(maybeJoin(projectDir, "commands"), projectOrigin, ctx, { nested: true }),
  );

  scan.tools.push(...scanToolsDir(join(userDir, "tools"), userOrigin, ctx));
  scan.tools.push(...scanToolsDir(maybeJoin(projectDir, "tools"), projectOrigin, ctx));

  scan.hooks.push(...scanHooksDir(join(userDir, "hooks", "pre"), "pre", userOrigin, ctx));
  scan.hooks.push(...scanHooksDir(join(userDir, "hooks", "post"), "post", userOrigin, ctx));
  scan.hooks.push(
    ...scanHooksDir(maybeJoin(projectDir, "hooks", "pre"), "pre", projectOrigin, ctx),
  );
  scan.hooks.push(
    ...scanHooksDir(maybeJoin(projectDir, "hooks", "post"), "post", projectOrigin, ctx),
  );

  scan.extensions.push(
    ...scanExtensionDir(join(userDir, "extensions"), userOrigin, ctx, {
      manifestKey: "extensions",
    }),
  );
  scan.extensions.push(
    ...scanExtensionDir(maybeJoin(projectDir, "extensions"), projectOrigin, ctx, {
      manifestKey: "extensions",
    }),
  );

  return scan;
}
