import { configFrom } from "../config/schema.ts";
import { formatProblem } from "../config/settings.ts";
import { confirmFoldersTrusted } from "../config/trust.ts";
import { diagnostics } from "../diagnostics.ts";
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
  const settings = openSettings(args, { home, workspace }, (error) =>
    diagnostics.report(String(error)),
  );
  await confirmSettingsReadable(settings);
  const config = configFrom(settings, home);
  // An untrusted folder is read by nothing: no git, no rule file, no plugin.
  const folders = [workspace, ...existingDirectories(args.addDirs, workspace)];
  await confirmFoldersTrusted(config.projectConfig.requireTrust, home, folders, processIo());
  return { settings, config, problems: settings.problems.map(formatProblem) };
}
