/**
 * GitHub Copilot capability finder. User scope reads ~/.copilot (or
 * COPILOT_HOME); project scope reads cwd/.github (no walk-up in v1). Skills
 * come from skills dirs; instruction and prompt markdown files are modeled
 * as commands with format "instructions" so a later lane can surface them.
 */
import { join } from "node:path";
import { makeOrigin, type FinderContext } from "../context.ts";
import { maybeJoin } from "../fs-utils.ts";
import { scanCommandsDir, scanSkillsDir } from "../scanners.ts";
import { emptyScan, type DiscoveryScan } from "../types.ts";

export function findCopilotCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const userDir = ctx.env["COPILOT_HOME"] ?? join(ctx.homeDir, ".copilot");
  const projectDir = join(ctx.cwd, ".github");
  const userOrigin = makeOrigin("github", "user");
  const projectOrigin = makeOrigin("github", "project");

  scan.skills.push(...scanSkillsDir(maybeJoin(projectDir, "skills"), projectOrigin, ctx));
  scan.skills.push(...scanSkillsDir(join(userDir, "skills"), userOrigin, ctx));
  scan.commands.push(
    ...scanCommandsDir(maybeJoin(projectDir, "instructions"), projectOrigin, ctx, {
      format: "instructions",
    }),
  );
  scan.commands.push(
    ...scanCommandsDir(join(userDir, "instructions"), userOrigin, ctx, { format: "instructions" }),
  );
  scan.commands.push(
    ...scanCommandsDir(maybeJoin(projectDir, "prompts"), projectOrigin, ctx, {
      format: "instructions",
    }),
  );
  return scan;
}
