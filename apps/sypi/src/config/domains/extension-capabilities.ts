import { labelSettings } from "./label-table.ts";

/** What a package's permission capability means, in words, on its review card. */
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
});

export interface CapabilityLabels {
  readonly capabilityToolCatalog: string;
  readonly capabilityToolNested: string;
  readonly capabilityRunContinue: string;
  readonly capabilityDialogAsk: string;
}
