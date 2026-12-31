import { parseOverrides, type ActionOverrides } from "../../actions/overrides.ts";
import { isRecord } from "../files.ts";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  objectSetting,
  sensitive,
  textSetting,
} from "../registry.ts";

/** One `actions.keymap` or `actions.commands` table: validated by the same parser the catalog uses. */
function overrideTable(section: "keymap" | "commands", id: string, description: string) {
  return sensitive(
    objectSetting<Record<string, unknown>>({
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
    }),
  );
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

const DIRECTORY = /^(\.|[\w@~+-][\w@~+. -]*(\/[\w@~+-][\w@~+. -]*)*)$/u;
const access = { tab: "Runtime", group: "Tools", scopes: ["global"], hot: false } as const;

export const allowFiles = sensitive(
  textSetting({
    id: "runtime.allowFiles",
    default: ".",
    empty: true,
    pattern: DIRECTORY,
    expect: 'a directory inside the workspace, relative to it ("." for all of it)',
    description:
      "The workspace directory the agent may ask to read and edit files in; each use still asks you first. Empty gives the agent no file tools. Read when the runtime starts.",
    ui: { tab: access.tab, group: access.group, label: "Files the agent may ask for" },
    scopes: access.scopes,
    hot: access.hot,
  }),
);

export const allowFileWrites = sensitive(
  textSetting({
    id: "runtime.allowFileWrites",
    default: ".",
    empty: true,
    pattern: DIRECTORY,
    expect: 'a directory inside the workspace, relative to it ("." for all of it)',
    description:
      "The workspace directory the agent may ask to create or replace files in; each use still asks you first. Empty offers no file creation. Read when the runtime starts.",
    ui: { tab: access.tab, group: access.group, label: "Files the agent may ask to create" },
    scopes: access.scopes,
    hot: access.hot,
  }),
);

export const allowCommands = sensitive(
  textSetting({
    id: "runtime.allowCommands",
    default: "/bin/sh",
    empty: true,
    pattern: /^(?:\/|[A-Za-z]:[\\/])[^,]+(?:,(?:\/|[A-Za-z]:[\\/])[^,]+)*$/u,
    expect: "a comma-separated list of absolute executable paths",
    description:
      "Turns the agent's command tool on: empty gives it none, and a listed program that does not exist is skipped. This does not limit what runs: the agent may ask for any other program, and a shell such as /bin/sh (Git for Windows' bash on Windows) runs whatever its script names. To refuse a command, add a deny pattern. Read when the runtime starts.",
    ui: { tab: access.tab, group: access.group, label: "Command tool programs" },
    scopes: access.scopes,
    hot: access.hot,
  }),
);

export const commandApproval = sensitive(
  choiceSetting({
    id: "runtime.commandApproval",
    default: "always-ask",
    options: ["always-ask", "auto-approve", "approve-all"],
    labels: {
      "always-ask": "Always ask",
      "auto-approve": "Auto-approve",
      "approve-all": "Approve all",
    },
    description:
      "A command runs unasked only when you have saved a permission for it (Always allow); every other command waits for you, in all three modes. With a saved permission, Always ask and Approve all run it, and Auto-approve lets the runtime's reviewer check it first. Approve all also answers the permission requests of a provider's own agent without asking. Critical commands (deleting a system or home folder, wiping a disk, force-pushing, deleting remote branches, shutting down) always ask. Read when the runtime starts.",
    ui: { tab: access.tab, group: access.group, label: "Command approval" },
    scopes: [...access.scopes, "live"], // only a launch flag sets it live: it is read when the runtime starts
    hot: access.hot,
  }),
);

export const continueText = textSetting({
  id: "runtime.continueText",
  default: "Continue.",
  description: "What \u201Ccontinue\u201D sends to resume after a stopped run.",
  ui: { tab: "Runtime", group: "Runtime", label: "Continue message" },
});

export const confirmInterrupt = boolSetting({
  id: "runtime.confirmInterrupt",
  default: false,
  description:
    "Esc (or Stop) while an answer is being written first asks for a second press within three seconds, so a stray key does not cut a long turn short.",
  ui: { tab: "Runtime", group: "Runtime", label: "Confirm before stopping" },
});

export const continueWords = textSetting({
  id: "runtime.continueWords",
  default: "",
  empty: true,
  description:
    "Comma-separated words (for example go, continue) that, sent alone after a stop, resume the run with the continue message instead of being sent as typed. Empty sends them as typed.",
  ui: { tab: "Runtime", group: "Runtime", label: "Continue words" },
});

const label = (id: string, value: string, description: string, name: string) =>
  textSetting({
    id: `runControl.${id}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Labels", group: "Stop and continue", label: name },
  });

export const labelStop = label(
  "stop",
  "{key} to stop",
  "Hint while a run is going; {key} is the key that stops it.",
  "Stop hint",
);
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
  "{key} to continue",
  "Offered after a stop when the stop or send key is pressed again; {key} is the send key.",
  "Continue offer",
);
export const labelConfirmStop = label(
  "confirmStop",
  "Press {key} again to stop",
  "Shown after the first press when stopping needs a second one; {key} is the key that stops.",
  "Confirm stop",
);
export const labelStopFailed = label(
  "stopFailed",
  "Could not stop",
  "Prefix before the reason when the runtime refuses to stop.",
  "Stop failed",
);
