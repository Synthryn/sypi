import { parseOverrides, type ActionOverrides } from "../../actions/catalog.ts";
import { intSetting, objectSetting, textSetting } from "../registry.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One `actions.keymap` or `actions.commands` table: validated by the same parser the catalog uses. */
function overrideTable(section: "keymap" | "commands", id: string, description: string) {
  return objectSetting<Record<string, unknown>>({
    id,
    default: {},
    description,
    ui: {
      tab: "Keys",
      group: "Actions",
      label: section === "keymap" ? "Key bindings" : "Commands",
    },
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table" };
      const { problems } = parseOverrides({ [section]: value });
      return problems.length === 0 ? { value } : { error: problems.join("; ") };
    },
  });
}

export const actionsKeymap = overrideTable(
  "keymap",
  "actions.keymap",
  'Rebinds an action: [actions.keymap."run.stop"] keys = ["ctrl+x"]; an empty list unbinds it.',
);

export const actionsCommands = overrideTable(
  "commands",
  "actions.commands",
  'Renames, aliases or hides an action: [actions.commands."session.new"] rename = "fresh".',
);

/** The two tables as the action catalog reads them. */
export function actionOverrides(
  keymap: Record<string, unknown>,
  commands: Record<string, unknown>,
): ActionOverrides {
  return parseOverrides({ keymap, commands }).overrides;
}

export const toolHeartbeatMs = intSetting({
  id: "runtime.toolHeartbeatMs",
  default: 2000,
  min: 0,
  max: 3_600_000,
  description:
    "Interval between elapsed-time updates of a running tool, in milliseconds; 0 turns them off. Read when the runtime starts.",
  ui: { tab: "Runtime", group: "Runtime", label: "Tool heartbeat (ms)" },
  scopes: ["global"],
  hot: false,
});

export const continueText = textSetting({
  id: "runtime.continueText",
  default: "Continue.",
  description: "What \u201Ccontinue\u201D sends to resume after a stopped run.",
  ui: { tab: "Runtime", group: "Runtime", label: "Continue message" },
});

const label = (id: string, value: string, description: string, name: string) =>
  textSetting({
    id: `runControl.${id}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Text", group: "Stop and continue", label: name },
  });

export const labelStop = label("stop", "Esc to stop", "Hint while a run is going.", "Stop hint");
export const labelStopping = label(
  "stopping",
  "Stopping\u2026",
  "Shown after a stop was requested, until the runtime confirms.",
  "Stopping",
);
export const labelStopped = label(
  "stopped",
  "Stopped",
  "Shown once the runtime confirms the run was cancelled.",
  "Stopped",
);
export const labelContinue = label(
  "continue",
  "Enter to continue",
  "Offered after a stop when Esc or Enter is pressed again.",
  "Continue offer",
);
export const labelStopFailed = label(
  "stopFailed",
  "Could not stop",
  "Prefix before the reason when the runtime refuses to stop.",
  "Stop failed",
);
