import { intSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("extensionOps", "Plugin updates and removal", {
  updateProgress: [
    "Update details",
    "Update: {state}; retained runs: {runs}; writers: {writers}",
    "Shown in the update's details; {state}, {runs} and {writers} come from the runtime.",
  ],
  updateStaged: [
    "Update staged text",
    "Update to {version} is ready to switch on",
    "Shown while an update waits to start; {name} and {version} name the package.",
  ],
  updateActivating: [
    "Update starting text",
    "Switching {name} to {version}",
    "Shown while an update starts; {name} and {version} name the package.",
  ],
  updateDraining: [
    "Update finishing text",
    "{name} {version} is on; the old version is still finishing its work",
    "Shown while the old version's work winds down; {name} and {version} name the package.",
  ],
  updateDone: [
    "Update done text",
    "{name} is up to date at {version}",
    "Shown once an update settled; {name} and {version} name the package.",
  ],
  updateRefused: [
    "Update refused text",
    "The update of {name} was not applied",
    "Shown when the runtime refused an update; {name} names the package.",
  ],
  detailsShow: [
    "Show details button",
    "Show update details",
    "Button that unfolds the technical details.",
  ],
  detailsHide: [
    "Hide details button",
    "Hide update details",
    "Button that folds the technical details.",
  ],
  installedNotice: [
    "Installed text",
    "Installed {name} {version}",
    "Shown after an install; {name} and {version} name the package.",
  ],
  updatedNotice: [
    "Updated text",
    "Updated {name} to {version}",
    "Shown after an update; {name} and {version} name the package.",
  ],
  profileRefreshed: [
    "Profile refreshed text",
    "Profile refreshed",
    "Shown when the profile changed while an action ran and was read again.",
  ],
  drainLabel: [
    "Drain button",
    "Drain old work",
    "Button that waits for the old version's work to finish.",
  ],
  cancelWorkLabel: [
    "Cancel work button",
    "Cancel old work",
    "Button that cancels the old version's work.",
  ],
  cleanupNote: [
    "Cleanup note",
    "Committed cleanup: {reason}",
    "Shown when an update committed but its cleanup reported a problem.",
  ],
  refusedNote: ["Refused note", "Refused: {reason}", "Shown when the runtime refused an update."],
  removeDeleteLabel: [
    "Remove delete button",
    "Remove and delete package data",
    "Button that removes a package and deletes its stored data.",
  ],
  confirmDelete: [
    "Confirm delete button",
    "Confirm remove and delete data ({mode})",
    "Confirms removal that deletes data; {mode} is drain or cancel.",
  ],
  dataLine: [
    "Data line",
    "Profile {profile}: namespace {namespace}",
    "One place a package stores data, shown before its deletion.",
  ],
  dataUnattributed: [
    "Unattributed data text",
    "Some stored data belongs to no profile",
    "Shown when a package has data the runtime cannot attribute to a profile.",
  ],
  dataHeading: ["Data heading", "Package data", "Heading over where a package stores data."],
  removingLabel: [
    "Removing text",
    "Removing…",
    "Label of the button that started a removal while the runtime carries it out.",
  ],
  removedKept: ["Removed text", "Package removed", "Shown after a package was removed."],
  removedPurged: [
    "Removed and deleted text",
    "Package removed and package data deleted",
    "Shown after a package was removed together with its data.",
  ],
  collisionHeading: [
    "Collision heading",
    "Active command name collision",
    "Over the commands the package shares a name with.",
  ],
  collisionLine: [
    "Collision line",
    "profile {profile}: /{name} also offered by {owners}",
    "One shared command name; {owners} are the packages already offering it.",
  ],
  orderHeading: ["Order heading", "Plugin execution order", "Heading of the plugin order editor."],
  orderLoading: [
    "Order loading text",
    "Loading plugin settings…",
    "Shown in the plugin order editor while the runtime is still starting its plugins.",
  ],
  orderNoConflicts: [
    "No conflicts text",
    "No order conflicts",
    "Shown when the requested order has no conflicts.",
  ],
  orderResolved: [
    "Resolved text",
    "Resolved order: {order}",
    "The order that applies; {order} lists the packages.",
  ],
  orderNone: [
    "No hooks text",
    "No eligible hooks or observers",
    "Shown when no package takes part in the order.",
  ],
  orderEarlier: ["Earlier button", "Earlier", "Button that moves a package earlier in the order."],
  orderLater: ["Later button", "Later", "Button that moves a package later in the order."],
  orderApply: [
    "Apply order button",
    "Apply plugin order to draft",
    "Button that puts the edited order into the profile draft.",
  ],
  orderApplied: [
    "Order applied text",
    "Plugin order updated in draft",
    "Shown after the order went into the profile draft.",
  ],
  orderSave: ["Save button", "Save profile changes", "Button that publishes the profile draft."],
  orderSaved: ["Saved text", "Profile saved", "Shown after the profile draft was saved."],
  layoutHeading: ["Layout heading", "Plugin layout", "Heading of the plugin layout controls."],
  layoutNone: [
    "No layouts text",
    "No plugin layouts registered",
    "Shown when no package offers a layout.",
  ],
  layoutRetired: [
    "Retired layout text",
    "That layout is no longer registered; the draft is kept",
    "Shown when a layout control names a registration that is gone.",
  ],
  layoutLeft: ["Left button", "Left", "Button that places a layout in the left sidebar."],
  layoutRight: ["Right button", "Right", "Button that places a layout in the right sidebar."],
  layoutEarlier: ["Layout earlier button", "Earlier", "Button that moves a layout up."],
  layoutLater: ["Layout later button", "Later", "Button that moves a layout down."],
  layoutRemove: [
    "Layout remove button",
    "Unplace",
    "Button that takes a layout out of the sidebars.",
  ],
  layoutExpand: ["Layout expand button", "Expand", "Button that unfolds a placed layout."],
  layoutCollapse: ["Layout collapse button", "Collapse", "Button that folds a placed layout."],
  layoutPlaced: ["Placed text", "{slot}", "Where a layout is placed; {slot} names the side."],
  layoutUnplaced: ["Unplaced text", "not placed", "Shown for a layout that is in no sidebar."],
  draftKept: [
    "Draft kept text",
    "Unsaved layout changes",
    "Shown while the layout draft differs from the profile.",
  ],
  toolsHeading: [
    "Model tools heading",
    "Tools offered to the model",
    "Heading over the plugin tools a profile offers the model.",
  ],
  toolsNote: [
    "Model tools note",
    "Each call still asks for your consent.",
    "Shown under the tools heading; offering a tool never allows it.",
  ],
  toolsNone: [
    "No tools text",
    "No plugin tools registered",
    "Shown when no package offers a model tool.",
  ],
  toolOn: ["Tool on text", "offered", "Shown for a tool the profile offers the model."],
  toolOff: ["Tool off text", "off", "Shown for a tool the profile does not offer."],
  toolOnButton: ["Tool on button", "Offer", "Button that offers a tool to the model."],
  toolOffButton: ["Tool off button", "Withdraw", "Button that stops offering a tool to the model."],
  upgradeNotice: [
    "Moved packages notice",
    "/stats, lazygit and Neovim panes and split view are now packages and are not installed here: {names}. Review them to keep using them.",
    "Shown once after an upgrade when packages that used to be built in are not installed; {names} lists them.",
  ],
  upgradeReview: [
    "Moved package button",
    "Review {id}",
    "Button on that notice that opens the install review of one package; {id} is its id.",
  ],
  upgradeDismiss: [
    "Moved packages dismiss button",
    "Dismiss",
    "Button on that notice that closes it for good.",
  ],
  permissionAllowedToast: [
    "Permission given toast",
    "{name} can now work in every folder.",
    "Shown after a plugin was given permission in every folder; {name} is the plugin. Empty shows nothing.",
  ],
  permissionRefusedToast: [
    "Permission refused toast",
    "{name} stays off outside {folder}. You can give it permission on the Plugins page.",
    "Shown after a plugin was not allowed outside the folder it has permission in; {name} and {folder} fill in. Empty shows nothing.",
  ],
  problemToast: [
    "Problem toast text",
    "{name}: {problem}",
    "Shown as a toast when the runtime reports a new problem with a package, such as a refused view; {name} and {problem} fill in. Empty shows nothing.",
  ],
  toolsFull: [
    "Tool limit text",
    "A profile offers at most {limit} tools",
    "Shown when offering one more tool would pass the limit; {limit} is the maximum.",
  ],
});

const extensionOpsPollMs = intSetting({
  id: "extensionOps.pollMs",
  default: 1500,
  min: 0,
  max: 60000,
  description:
    "How often an update in progress is read again, in milliseconds; 0 reads only on demand.",
  ui: {
    tab: "Plugins",
    group: "Plugin updates and removal",
    label: "Update progress interval",
  },
});

export const EXTENSION_OPS_SETTINGS = [...labels.list, extensionOpsPollMs] as const;

export type ExtensionOpsConfig = ReturnType<typeof labels.read> & { readonly pollMs: number };

export function extensionOpsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ExtensionOpsConfig {
  return { ...labels.read(get), pollMs: get(extensionOpsPollMs) };
}
