import { sensitive } from "../registry.ts";
import { textTable, type TextDefinitions } from "../text-table.ts";

const ROWS = textTable(
  "models",
  { group: "Models" },
  {
    destinationTitle: [
      "History goes to another account",
      "Destination heading",
      "Heading of the question asked before history is sent to a different account.",
    ],
    destinationNotice: [
      "This conversation's history will be sent to {to} instead of {from}.",
      "Destination notice",
      "Says where the history goes after the switch; {from} and {to} name the destinations.",
    ],
    destinationName: [
      "{provider} / {account} / {model}",
      "Destination name",
      "How a destination is named; {provider}, {account} and {model}.",
    ],
    destinationConfirm: [
      "Send history there",
      "Destination confirm button",
      "Accepts the change of destination and switches.",
    ],
    confirmTitle: [
      "Send your prompts to {origin}?",
      "Host confirmation title",
      "Heading of the card that asks before a remote host is used; {origin}.",
    ],
    confirmBody: [
      "Your prompts and the code in them will be sent to this host. Allow it only if you trust it.",
      "Host confirmation warning",
      "Warning on the card that asks before a remote host is used.",
    ],
    confirmAllow: ["Allow", "Allow button", "Confirms the remote host."],
    installTitle: [
      "Install {provider}'s agent?",
      "Agent install title",
      "Heading of the card that asks before a provider's agent program is downloaded; {provider}.",
    ],
    installBody: [
      "This downloads a program from the source below and runs it on this machine. Nothing is downloaded until you approve this exact release.",
      "Agent install notice",
      "Warning on the card that asks before a provider's agent program is downloaded.",
    ],
    installApprove: ["Install this release", "Agent install button", "Approves the shown release."],
    installVersion: ["Version", "Agent version label", "Label of the release version."],
    installSource: ["Downloaded from", "Agent source label", "Label of the download address."],
    installSize: ["Size", "Agent size label", "Label of the download size."],
    installChecksum: ["SHA-256", "Agent checksum label", "Label of the published checksum."],
    installVerification: [
      "Verification",
      "Agent verification label",
      "Label of how the download is checked.",
    ],
    installLocation: ["Installed to", "Agent location label", "Label of the install folder."],
    installRuns: ["Runs", "Agent program label", "Label of the program and its arguments."],
    installLicense: ["License", "Agent license label", "Label of the program's license."],
    installUnknownSize: ["not published", "Unknown size text", "Said when the size is unknown."],
  },
);

/** What a person agrees to when history, prompts or a program change hands: a project file cannot reword it. */
export const MODELS_CONSENT_TEXT = Object.fromEntries(
  Object.entries(ROWS).map(([key, definition]) => [key, sensitive(definition)]),
) as TextDefinitions<keyof typeof ROWS>;
