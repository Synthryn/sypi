import type { FlagSpec } from "./table.ts";

/** Repeatable; the launch arguments turn the folders into the `pluginBundles.directories` setting for the run. */
export const PLUGIN_DIR_FLAG: FlagSpec = {
  flag: "--plugin-dir",
  alias: "--extension",
  short: "-e",
  section: "tools",
  value: "folder",
  path: "dir",
  repeatable: true,
  summary:
    "Use this folder for this run: an SDK plugin is reviewed and asked about first; plugin bundles are listed disabled.",
};
