import {
  boolSetting,
  choiceSetting,
  intSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import { labelSettings } from "./label-table.ts";
import { capabilities, type CapabilityLabels } from "./extension-capabilities.ts";

const labels = labelSettings("extensions", "Plugin manager", {
  title: ["Title", "Plugins", "Heading of the plugin manager."],
  emptyLabel: [
    "Empty text",
    "No plugins installed.",
    "Title of the card shown when nothing is installed.",
  ],
  emptyHint: [
    "Empty hint",
    "Plugins add tools and views; review one from a folder above or from the catalog.",
    "One line under the empty title.",
  ],
  emptyAction: [
    "Empty action button",
    "Review the {id} plugin",
    "Button on the empty card that reviews the first catalog plugin; {id} is its id.",
  ],
  installedHeading: ["Installed heading", "Installed", "Heading over the installed plugins."],
  catalogHeading: ["Catalog heading", "Available", "Heading over the catalog's plugins."],
  pathPlaceholder: [
    "Path hint",
    "Plugin folder path",
    "Hint in the field that takes a local plugin folder.",
  ],
  reviewLabel: [
    "Review button",
    "Review",
    "Label of the button that opens the review of a package.",
  ],
  reviewTitle: [
    "Review heading",
    "Review before installing",
    "Heading of the review shown before anything is installed.",
  ],
  catalogReviewLabel: [
    "Catalog review button",
    "Show details",
    "Label of the button that opens the review of a catalog package.",
  ],
  installLabel: [
    "Install button",
    "Install",
    "Label of the button that installs the reviewed package.",
  ],
  updateLabel: ["Update button", "Update", "Label of the button that reviews an update."],
  removeLabel: ["Remove button", "Remove", "Label of the button that removes a plugin."],
  enableLabel: ["Enable button", "Enable", "Label of the button that turns a plugin on."],
  disableLabel: ["Disable button", "Disable", "Label of the button that turns a plugin off."],
  detailsLabel: [
    "Show details button",
    "Show details",
    "Label of the button that shows what an installed plugin runs, its permissions, commands and tools.",
  ],
  hideDetailsLabel: [
    "Hide details button",
    "Hide details",
    "Label of the button that folds an installed plugin's details away again.",
  ],
  restartLabel: [
    "Restart button",
    "Restart",
    "Label of the button that starts a stopped plugin again.",
  ],
  pendingLabel: [
    "Working text",
    "Working…",
    "Label of a plugin's button while the runtime turns it on or off.",
  ],
  cancelLabel: ["Cancel button", "Cancel", "Label of the button that abandons a review."],
  closeLabel: ["Close button", "Close", "Label of the button that closes the manager."],
  removeQuestion: [
    "Remove question",
    "Remove {name} for good?",
    "Asked before a plugin is removed; {name} is the plugin.",
  ],
  removeYes: ["Remove confirmation", "Yes, remove", "Label of the button that confirms a removal."],
  permissionsLabel: [
    "Permissions heading",
    "Permissions",
    "Heading over the permissions a package asks for.",
  ],
  everyFolderLabel: [
    "Every folder text",
    "These apply in every folder.",
    "Shown under the permissions of a package being installed or updated: they hold in every folder.",
  ],
  needsPermissionLabel: [
    "Needs permission text",
    "Needs permission in this folder",
    "Shown on a plugin that has permission only in another folder and does not run in this one.",
  ],
  givePermissionLabel: [
    "Give permission button",
    "Give it permission",
    "Label of the button that lets a plugin work in every folder.",
  ],
  inheritLabel: [
    "Inherited permissions text",
    "Uses the permissions of your profile",
    "Shown for a package that asks for no permissions of its own.",
  ],
  noPermissionsLabel: [
    "No permissions text",
    "Asks for no permissions",
    "Shown for a package that asks for nothing.",
  ],
  hostValuesLabel: [
    "Host values heading",
    "Receives from SyPi",
    "Heading over the values SyPi hands a package when it starts.",
  ],
  clientSurfacesLabel: [
    "Screens heading",
    "Adds to SyPi's screen",
    "Heading over the pages and terminals a package adds to the client itself.",
  ],
  clientPageLine: [
    "Page line",
    "Page: {title} ({slash})",
    "One full-screen page a package adds; {title} is its name and {slash} the commands that open it.",
  ],
  clientTerminalLine: [
    "Terminal line",
    "Terminal: {title} (runs the command in your settings)",
    "One terminal a package may open; the program it runs is always your setting.",
  ],
  programLabel: [
    "Program warning",
    "Runs {command} with full access to your account",
    "Shown for a package that runs a program; {command} is that program.",
  ],
  declarativeLabel: [
    "Declarative text",
    "Declarative only: runs no program",
    "Shown for a package that runs no program.",
  ],
  filesLabel: ["Files heading", "Files", "Heading over the files a package adds."],
  commandsLabel: ["Commands heading", "Commands", "Heading over the commands a package adds."],
  toolsLabel: ["Tools heading", "Tools", "Heading over the tools a package gives the agent."],
  everyCallLabel: [
    "Asks every call text",
    "Asks before every call",
    "Shown before a tool whose every call needs its own approval, never a session or saved permission.",
  ],
  segmentsLabel: [
    "Status segments heading",
    "Status segments",
    "Heading over the status segments a package adds.",
  ],
  actionsLabel: ["Actions heading", "Actions", "Heading over the actions a package adds."],
  enabledLabel: ["Enabled text", "enabled", "Status of a plugin that is on."],
  disabledLabel: ["Disabled text", "disabled", "Status of a plugin that is off."],
  versionLabel: [
    "Version text",
    "v{version}",
    "How a version is written; {version} is the number.",
  ],
  upgradeLabel: [
    "Upgrade text",
    "{from} -> {to}",
    "How an update is written in its review; {from} is installed and {to} is offered.",
  ],
  trustLabel: [
    "Trust heading",
    "Trust",
    "Heading over the runtime's warning about trusting a package.",
  ],
  sourceLabel: [
    "Source heading",
    "Read from",
    "Heading over where the install reads the package archive from.",
  ],
  digestLabel: [
    "Digest text",
    "digest {digest}",
    "How an archive digest is written; {digest} is it.",
  ],
  copyDigestLabel: [
    "Copy digest button",
    "Copy digest",
    "Button in a review that copies the whole archive digest, which the review shows shortened.",
  ],
  pinnedLabel: [
    "Catalog pin text",
    "matches the catalog's pinned digest",
    "Shown when the archive's digest equals the one the catalog pins.",
  ],
  downloadsLabel: [
    "Downloads heading",
    "Would also download",
    "Heading over what the install would fetch besides the archive.",
  ],
  noDownloadsLabel: [
    "Nothing downloaded text",
    "Nothing is downloaded",
    "Shown when the install fetches nothing from the network.",
  ],
  noSourceLabel: [
    "No source text",
    "Type the path of the new version above and press Review.",
    "Shown when an update is asked for a package whose source is not known.",
  ],
  moreFiles: [
    "More files text",
    "and {count} more",
    "Shown after the listed files when there are more; {count} is how many.",
  ],
  memoryLabel: [
    "Memory text",
    "Memory {value}",
    "Shown on a running plugin; {value} is its resident memory with the unit.",
  ],
  memoryJsLabel: [
    "Thread memory text",
    "Memory (JS) {value}",
    "Shown on a plugin running in a thread; {value} is its JavaScript heap plus its child processes' memory, with the unit.",
  ],
  cpuLabel: [
    "CPU text",
    "CPU {value}%",
    "Shown on a running plugin; {value} is its recent CPU use, 100 being one full core.",
  ],
  keptAwakeLabel: [
    "Kept awake text",
    "Kept awake: {reason}",
    "Shown on a running plugin for each keep-alive hold it has open; {reason} is the reason the plugin gave.",
  ],
  notRunningLabel: [
    "Not running text",
    "not running",
    "Shown instead of memory and CPU on an enabled plugin the runtime does not run.",
  ],
  heavyLabel: [
    "Heavy text",
    "Heavy",
    "Chip on a plugin that uses more memory or CPU than the limits in this tab.",
  ],
});

const extensionsConfirmRemove = sensitive(
  boolSetting({
    id: "extensions.confirmRemove",
    default: true,
    description: "Ask before a plugin is removed.",
    ui: { tab: "Plugins", group: "Plugin manager", label: "Confirm removal" },
  }),
);
const extensionsShowCatalog = boolSetting({
  id: "extensions.showCatalog",
  default: true,
  description: "List the catalog's plugins that are not installed yet.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Show catalog" },
});
const extensionsHeavyMemory = intSetting({
  id: "extensions.heavyMemoryMb",
  default: 256,
  min: 1,
  max: 65536,
  description: "Resident memory, in MB, above which a running plugin is flagged as heavy.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Heavy memory (MB)" },
});
const extensionsHeavyCpu = intSetting({
  id: "extensions.heavyCpuPercent",
  default: 50,
  min: 1,
  max: 6400,
  description:
    "Recent CPU use, in percent of one core, above which a running plugin is flagged as heavy.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Heavy CPU (%)" },
});
const extensionsResourcePoll = intSetting({
  id: "extensions.resourcePollMs",
  default: 2000,
  min: 0,
  max: 60000,
  description:
    "Milliseconds between readings of each plugin's memory and CPU while the manager is open; 0 reads once. Nothing is read while it is closed.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Resource reading interval" },
});
const extensionsMaxFiles = intSetting({
  id: "extensions.maxFiles",
  default: 12,
  min: 1,
  max: 500,
  description: "Files of a package listed in its review before 'and N more'.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Files in review" },
});
const extensionsFieldMaxLines = intSetting({
  id: "extensions.fieldMaxLines",
  default: 4,
  min: 1,
  max: 20,
  description: "Rows a text field here grows to as its value wraps; past them it shows the end.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Field rows" },
});

const extensionsReviewWidth = intSetting({
  id: "extensions.reviewWidth",
  default: 80,
  min: 40,
  max: 300,
  description: "Width of the review sheet, in cells; it never grows past the screen.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Review width" },
});

const extensionsEnableScope = choiceSetting({
  id: "extensions.enableScope",
  default: "project",
  options: ["project", "global", "profile"] as const,
  description:
    "Where turning a plugin on or off applies: this project, every project, or this profile.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Enable scope" },
});
const extensionsSettleMode = choiceSetting({
  id: "extensions.settleMode",
  default: "drain",
  options: ["drain", "cancel"] as const,
  description:
    "What happens to work still running under an old version or a removed plugin: wait for it to finish, or cancel it.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Running work" },
});
const extensionsPurgeOnRemove = boolSetting({
  id: "extensions.purgeOnRemove",
  default: false,
  description: "Delete the data a plugin stored when it is removed.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Delete data on removal" },
});

export const extensionsUpgradeDone = boolSetting({
  id: "extensions.upgradeNoticeDone",
  default: false,
  scopes: ["global", "live"],
  description:
    "The one-time offer to install the stats and panes packages (they were part of the client before) was answered or dismissed. It is not shown again once true.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Package offer answered" },
});

export const EXTENSIONS_SETTINGS = [
  ...labels.list,
  ...capabilities.list,
  extensionsConfirmRemove,
  extensionsHeavyMemory,
  extensionsHeavyCpu,
  extensionsResourcePoll,
  extensionsShowCatalog,
  extensionsMaxFiles,
  extensionsFieldMaxLines,
  extensionsReviewWidth,
  extensionsEnableScope,
  extensionsSettleMode,
  extensionsPurgeOnRemove,
  extensionsUpgradeDone,
] as const;

export type ExtensionsConfig = ReturnType<typeof labels.read> &
  CapabilityLabels & {
    readonly confirmRemove: boolean;
    readonly showCatalog: boolean;
    readonly maxFiles: number;
    readonly fieldMaxLines: number;
    readonly reviewWidth: number;
    readonly enableScope: "project" | "global" | "profile";
    readonly settleMode: "drain" | "cancel";
    readonly purgeOnRemove: boolean;
    readonly heavyMemoryMb: number;
    readonly heavyCpuPercent: number;
    readonly resourcePollMs: number;
    readonly upgradeNoticeDone: boolean;
  };

export function extensionsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ExtensionsConfig {
  return {
    ...labels.read(get),
    ...capabilities.read(get),
    confirmRemove: get(extensionsConfirmRemove),
    showCatalog: get(extensionsShowCatalog),
    maxFiles: get(extensionsMaxFiles),
    fieldMaxLines: get(extensionsFieldMaxLines),
    reviewWidth: get(extensionsReviewWidth),
    enableScope: get(extensionsEnableScope),
    settleMode: get(extensionsSettleMode),
    purgeOnRemove: get(extensionsPurgeOnRemove),
    heavyMemoryMb: get(extensionsHeavyMemory),
    heavyCpuPercent: get(extensionsHeavyCpu),
    resourcePollMs: get(extensionsResourcePoll),
    upgradeNoticeDone: get(extensionsUpgradeDone),
  };
}
