import { labelSettings } from "./label-table.ts";

/** What a package's permission capabilities and host values mean, in words, on its review card. */
export const capabilities = labelSettings("extensions", "Extensions", "Extension manager", {
  capabilityToolCatalog: [
    "Tool list permission text",
    "tool.catalog: can read the name, description and input format of every tool this chat offers, other packages' tools included.",
    "Shown under the permission chips for a package that may read the run's tool list.",
  ],
  capabilityToolNested: [
    "Nested tools permission text",
    "tool.nested: can call this chat's other tools itself, many at a time, from inside its own tool. Each call goes through the same checks and approvals as if the model made it.",
    "Shown under the permission chips for a package that may call the run's tools from inside its own tool.",
  ],
  capabilitySessionRead: [
    "Past sessions permission text",
    "session.read: can list this profile's recent past sessions in this workspace (title, order, turn count) and read the text you and the agent wrote in them, cut to a size limit. It never sees tool output, attachments or another profile's sessions.",
    "Shown under the permission chips for a package that may read this profile's past sessions.",
  ],
  capabilitySessionCompact: [
    "Compact permission text",
    "session.compact: can ask this chat to summarize its earlier messages before the next request, as your own compact command does. It never sees the summary.",
    "Shown under the permission chips for a package that may compact this chat.",
  ],
  capabilitySessionName: [
    "Chat name permission text",
    "session.name: can read this chat's name and replace it.",
    "Shown under the permission chips for a package that may read or rename this chat.",
  ],
  capabilityRunContinue: [
    "Keep working permission text",
    "run.continue: can ask to keep the agent working past the turn limit. It never starts on its own: you are asked each time, and can say no.",
    "Shown under the permission chips for a package that may ask to keep a turn going past the profile's continuation limit.",
  ],
  capabilityDialogAsk: [
    "Dialog permission text",
    "dialog.ask: can ask you a question in a dialog (pick an option, confirm, type a line). It only shows a question with its name on it; you can dismiss it.",
    "Shown under the permission chips for a package that may ask you questions in a dialog.",
  ],
  hostValueUserThemesDirectory: [
    "Themes folder text",
    "Your themes folder",
    "Shown for a package that receives the location of your user themes folder.",
  ],
  hostValueSshAgentSocket: [
    "SSH agent text",
    "Your SSH agent (used only if you turn it on in the package)",
    "Shown for a package that is offered your SSH agent socket.",
  ],
  hostValuePackageSettings: [
    "Package settings text",
    "Its settings file and workspace",
    "Shown for a package that receives its own settings file and the workspace id.",
  ],
  hostValueDataDirectory: [
    "Data folder text",
    "A private folder for its own files",
    "Shown for a package that receives a private folder to keep its own files in.",
  ],
  hostValueHomeDirectory: [
    "Home folder text",
    "Your home folder (to read its own per-user files)",
    "Shown for a package that receives the location of your home folder.",
  ],
  hostValueEnvironmentPassthrough: [
    "Environment passthrough text",
    "Environment variables you name in its settings",
    "Shown for a package that receives the environment variables you list in its settings.",
  ],
});

export interface CapabilityLabels {
  readonly capabilityToolCatalog: string;
  readonly capabilityToolNested: string;
  readonly capabilitySessionRead: string;
  readonly capabilitySessionCompact: string;
  readonly capabilitySessionName: string;
  readonly capabilityRunContinue: string;
  readonly capabilityDialogAsk: string;
  readonly hostValueUserThemesDirectory: string;
  readonly hostValueSshAgentSocket: string;
  readonly hostValuePackageSettings: string;
  readonly hostValueDataDirectory: string;
  readonly hostValueHomeDirectory: string;
  readonly hostValueEnvironmentPassthrough: string;
}
