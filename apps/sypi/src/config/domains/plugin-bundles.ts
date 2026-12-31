import { isAbsolute } from "node:path";
import { objectSetting, sensitive, type ReadSetting } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const ui = { tab: "Plugins", group: "Plugin bundles" } as const;

export const pluginBundleDirectories = sensitive(
  objectSetting<readonly string[]>({
    id: "pluginBundles.directories",
    default: [],
    description:
      "Folders to read plugin bundles from, by absolute path (at most 16). A bundle is a folder with .claude-plugin/plugin.json, or a folder whose marketplace.json lists them. Reading a folder runs nothing: every bundle starts disabled, and its skills, prompts, hooks and MCP servers are used only after you review and enable it. `--plugin-dir` adds a folder for one run.",
    ui: { ...ui, label: "Bundle folders" },
    parse: (value) =>
      Array.isArray(value) &&
      value.length <= 16 &&
      value.every((path) => typeof path === "string" && path.length <= 1024 && isAbsolute(path))
        ? { value: [...(value as string[])] }
        : { error: "must be a list of at most 16 absolute folder paths" },
  }),
);

/** Bundle id -> fingerprint of the exact contents that were reviewed and enabled; a changed bundle is disabled again. */
export const pluginBundleConsent = sensitive(
  objectSetting<Readonly<Record<string, string>>>({
    id: "pluginBundles.consent",
    default: {},
    description:
      "The bundles you enabled, each with the fingerprint of what you reviewed. Written by the Enable and Disable buttons; a bundle whose contents changed is disabled until reviewed again.",
    ui: { ...ui, label: "Enabled bundles" },
    parse(value) {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return { error: "must map bundle ids to fingerprints" };
      const entries = Object.entries(value);
      return entries.length <= 256 &&
        entries.every(
          ([id, print]) => id.length <= 200 && typeof print === "string" && print.length <= 128,
        )
        ? { value: Object.fromEntries(entries) }
        : { error: "must map bundle ids to fingerprints" };
    },
  }),
);

const labels = labelSettings("pluginBundles", "Plugin bundles", {
  heading: ["Heading", "Plugin bundles", "Heading of the plugin bundles part of the manager."],
  empty: [
    "Empty text",
    "No bundles found. Add a folder in pluginBundles.directories or start with --plugin-dir.",
    "Shown when no bundle folder holds a bundle.",
  ],
  enableLabel: [
    "Enable button",
    "Review and enable",
    "Button that enables a bundle after its contents are listed.",
  ],
  disableLabel: [
    "Disable button",
    "Disable",
    "Button that disables a bundle and removes its MCP servers.",
  ],
  disabledText: ["Disabled text", "disabled", "Status of a bundle that is not enabled."],
  enabledText: ["Enabled text", "enabled", "Status of an enabled bundle."],
  changedText: [
    "Changed text",
    "changed since you enabled it: review it again",
    "Status of a bundle whose contents differ from what was enabled.",
  ],
  confirmLabel: [
    "Confirm button",
    "Enable exactly this",
    "Button under the review that enables the listed hooks and MCP servers.",
  ],
  cancelLabel: ["Cancel button", "Cancel", "Button that closes the review without enabling."],
  contents: [
    "Contents line",
    "{skills} skills, {commands} commands, {rules} rules, {hooks} hooks, {servers} MCP servers",
    "What a bundle holds; the counts are filled in.",
  ],
  skillsLine: [
    "Skills line",
    "Skills: {names}",
    "Names of the skills a bundle would offer; {names} lists them.",
  ],
  commandsLine: [
    "Commands line",
    "Commands: {names}",
    "Names of the saved prompts a bundle's commands would become; {names} lists them.",
  ],
  rulesLine: [
    "Rules line",
    "Rules: {names}",
    "Names of the saved prompts a bundle's rules would become; {names} lists them.",
  ],
  hookLine: [
    "Hook line",
    "Runs on {event}: {command}",
    "A hook the bundle would run, as a shell command; {event} and {command} are filled in.",
  ],
  serverLine: [
    "MCP server line",
    "Starts MCP server {name}: {command}",
    "An MCP server the bundle would start or reach; {name} and {command} are filled in.",
  ],
  variableLine: [
    "Server variable line",
    "Sets {name} for {server}: {value}",
    "A variable the bundle would start an MCP server with; {name}, {server} and {value} are filled in.",
  ],
  hiddenVariableLine: [
    "Hidden server variable line",
    "Sets {name} for {server}: {value}, hidden because it looks secret",
    "The same for a value that looks like a password or key; {value} is a mask with the length.",
  ],
  problemLine: [
    "Problem line",
    "Skipped {where}: {reason}",
    "A bundle that could not be read; the others still load.",
  ],
});

export const PLUGIN_BUNDLES_SETTINGS = [
  pluginBundleDirectories,
  pluginBundleConsent,
  ...labels.list,
] as const;

export const pluginBundlesConfig = (get: ReadSetting) => ({
  ...labels.read(get),
  directories: get(pluginBundleDirectories),
});
export type PluginBundlesConfig = ReturnType<typeof pluginBundlesConfig>;
