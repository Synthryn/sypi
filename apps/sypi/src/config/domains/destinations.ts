import { boolSetting, choiceSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("destinations", "Destinations", "Network destinations", {
  title: ["Title", "Network destinations", "Heading of the destinations list."],
  emptyLabel: [
    "Empty text",
    "No destinations",
    "Title of the card shown when there is no destination.",
  ],
  emptyHint: [
    "Empty hint",
    "Destinations are the hosts plugins may reach; add one to let a plugin make requests.",
    "One line under the empty title.",
  ],
  addLabel: ["Add button", "Add destination", "Starts a new destination."],
  editLabel: ["Edit button", "Edit {id}", "Edits one destination; {id} is its id."],
  saveLabel: ["Save button", "Save destination", "Saves the destination."],
  deleteLabel: ["Delete button", "Delete destination", "Deletes the destination being edited."],
  cancelLabel: ["Cancel button", "Cancel", "Leaves the form."],
  closeLabel: ["Close button", "Close", "Closes the panel."],
  idPlaceholder: ["Id hint", "Destination id", "Hint in the id field."],
  urlPlaceholder: ["URL hint", "Destination URL", "Hint in the URL field."],
  credentialPlaceholder: [
    "Credential hint",
    "Credential reference (optional)",
    "Hint in the credential reference field.",
  ],
  methodLabel: [
    "Method button",
    "Method: {method}",
    "Switches the request method; {method} is POST, GET, PATCH, PUT or DELETE.",
  ],
  privateLabel: [
    "Private addresses button",
    "Private addresses: {state}",
    "Switches private address access; {state} is on or off.",
  ],
  loopbackLabel: [
    "Loopback button",
    "Loopback development: {state}",
    "Switches plain HTTP for local development; {state} is on or off.",
  ],
  prefixLabel: [
    "Prefix button",
    "URL prefix: {state}",
    "Switches prefix matching of GET URLs; {state} is on or off.",
  ],
  maxResponsePlaceholder: [
    "Response cap hint",
    "Response cap in bytes, 1024-49152 (optional)",
    "Hint in the field capping a GET response.",
  ],
  maxFilePlaceholder: [
    "File cap hint",
    "File transfer cap in bytes (optional)",
    "Hint in the field capping workspace file uploads and saved responses.",
  ],
  bodyLabel: [
    "Credentialed body button",
    "Return credentialed response: {state}",
    "Switches whether a GET answer made with a stored token is handed to the plugin; {state} is on or off.",
  ],
  bodyRisk: [
    "Credentialed body warning",
    "On: the plugin can read what the server returns for your token, such as private data.",
    "Warning shown while the credentialed response is returned to the plugin.",
  ],
  badNumber: [
    "Number error",
    "{field} must be a whole number of bytes",
    "Shown for a cap that is not a whole number; {field} names it.",
  ],
  on: ["On text", "on", "Word for an option that is on."],
  off: ["Off text", "off", "Word for an option that is off."],
  revisionLine: [
    "Revision text",
    "revision {revision}",
    "How a destination's revision is written.",
  ],
  credentialLine: [
    "Credential text",
    "credential {reference}",
    "How a destination's credential reference is written.",
  ],
  noCredential: [
    "No credential text",
    "no credential",
    "Shown for a destination without a credential.",
  ],
  failed: [
    "Failure text",
    "{reason}",
    "Shown when the runtime refuses a change; {reason} is its words.",
  ],
});

export const destinationsDefaultMethod = choiceSetting({
  id: "destinations.defaultMethod",
  default: "POST",
  options: ["POST", "GET", "PATCH", "PUT", "DELETE"] as const,
  description: "Method a new destination starts with.",
  ui: { tab: "Destinations", group: "Network destinations", label: "New destination method" },
});
export const destinationsShowRevision = boolSetting({
  id: "destinations.showRevision",
  default: true,
  description: "Show each destination's revision.",
  ui: { tab: "Destinations", group: "Network destinations", label: "Show revision" },
});

export const DESTINATIONS_SETTINGS = [
  ...labels.list,
  destinationsDefaultMethod,
  destinationsShowRevision,
] as const;

export type DestinationsConfig = ReturnType<typeof labels.read> & {
  readonly defaultMethod: "POST" | "GET" | "PATCH" | "PUT" | "DELETE";
  readonly showRevision: boolean;
};

export function destinationsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): DestinationsConfig {
  return {
    ...labels.read(get),
    defaultMethod: get(destinationsDefaultMethod),
    showRevision: get(destinationsShowRevision),
  };
}
