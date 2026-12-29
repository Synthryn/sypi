import { configFrom } from "../config/schema.ts";
import { formatProblem } from "../config/settings.ts";
import { confirmFoldersTrusted } from "../config/trust.ts";
import { diagnostics } from "../diagnostics.ts";
import { LINEAR_SUPPORTED, LINEAR_UNAVAILABLE, linearRefusal } from "../features/linear/support.ts";
import { existingDirectories } from "../features/session-commands/directory.ts";
import type { LaunchArguments } from "../runtime/launch-args.ts";
import { openSettings } from "./overrides.ts";
import { confirmSettingsReadable, processIo } from "./shared-io.ts";

/** The terminal launch's settings, with everything a person must answer before the runtime starts. */
export async function openLaunchSettings(
  args: Pick<LaunchArguments, "config" | "overrides" | "addDirs">,
  home: string,
  workspace: string,
) {
  const refusal = linearRefusal(args.overrides);
  if (refusal !== undefined) throw new Error(refusal);
  const settings = openSettings(args, { home, workspace }, (error) =>
    diagnostics.report(String(error)),
  );
  await confirmSettingsReadable(settings);
  const config = configFrom(settings, home);
  // An untrusted folder is read by nothing: no git, no rule file, no plugin.
  const folders = [workspace, ...existingDirectories(args.addDirs, workspace)];
  await confirmFoldersTrusted(config.projectConfig.requireTrust, home, folders, processIo());
  const problems = settings.problems.map(formatProblem);
  if (config.appearance.linear && !LINEAR_SUPPORTED) problems.push(LINEAR_UNAVAILABLE);
  return { settings, config, problems };
}
