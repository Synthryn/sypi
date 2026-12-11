import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const text = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `quit.${key}`,
    default: value,
    description,
    ui: { tab: "Labels", group: "Quit", label },
  });

const quitDialogWidth = intSetting({
  id: "quit.dialogWidth",
  default: 64,
  min: 30,
  max: 200,
  description: "Columns the quit dialog takes (less on a narrower window).",
  ui: { tab: "Appearance", group: "Quit", label: "Dialog width (columns)" },
});
const quitRuntimeWaitMs = intSetting({
  id: "quit.runtimeWaitMs",
  default: 1500,
  min: 200,
  max: 60000,
  description:
    "Milliseconds quitting waits for the runtime to answer before it gives up on the answer: a quit the runtime cannot answer leaves anyway; a stop it cannot confirm reports that.",
  ui: { tab: "Behaviour", group: "Quit", label: "Runtime wait (ms)" },
});
const quitRememberDefault = boolSetting({
  id: "quit.rememberDefault",
  default: false,
  description: 'Start the quit dialog with "remember my choice" ticked.',
  ui: { tab: "Behaviour", group: "Quit", label: "Remember choice by default" },
});
const quitPrintResume = boolSetting({
  id: "quit.printResume",
  default: true,
  description:
    "After SyPi closes, print the command that continues the session. Empty and private sessions print nothing.",
  ui: { tab: "Behaviour", group: "Quit", label: "Print the resume command" },
});
const quitResumeLabel = text(
  "resumeLabel",
  "Resume this session with:",
  "Resume command heading",
  "Printed before the resume command when SyPi closes.",
);
const quitTitle = text(
  "title",
  "Quit with work running?",
  "Dialog title",
  "Heading of the dialog that asks what happens to running or queued work.",
);
const quitBody = text(
  "body",
  "Active or queued work remains. Choose what happens when this UI closes.",
  "Dialog text",
  "Explanation under the title.",
);
const quitApprovalWait = text(
  "approvalWait",
  "Approval pending: it waits {minutes} min in the background, then is cancelled.",
  "Approval wait note",
  "Shown when an approval is pending; {minutes} is filled in from approvals.unattendedMinutes.",
);
const quitApprovalForever = text(
  "approvalForever",
  "Approval pending: it waits in the background until you return.",
  "Approval wait note (no limit)",
  "Shown when an approval is pending and approvals.unattendedMinutes is 0.",
);
const quitBackgroundLabel = text(
  "backgroundLabel",
  "Keep running in background",
  "Background button",
  "Button that leaves the work running in the runtime and closes this UI.",
);
const quitStopLabel = text(
  "stopLabel",
  "Stop and quit",
  "Stop button",
  "Button that stops the work and closes this UI.",
);
const quitRememberLabel = text(
  "rememberLabel",
  "Remember my choice",
  "Remember checkbox",
  "Checkbox that makes the chosen button the answer from now on.",
);
const quitMarkOn = text(
  "markOn",
  "\u25A0",
  "Ticked mark",
  "Drawn before the remember label while it is ticked.",
);
const quitMarkOff = text(
  "markOff",
  "\u25A1",
  "Unticked mark",
  "Drawn before the remember label while it is not ticked.",
);
const quitCancelLabel = text(
  "cancelLabel",
  "Cancel",
  "Cancel button",
  "Button that keeps the UI open.",
);
const quitWaiting = text(
  "waiting",
  "Waiting for runtime confirmation\u2026",
  "Waiting text",
  "Shown while the runtime confirms the choice.",
);
const quitSettingsTitle = text(
  "settingsTitle",
  "Quit settings",
  "Preference title",
  "Heading of the dialog that sets the remembered choice.",
);
const quitSettingsSummary = text(
  "settingsSummary",
  "When quitting with work: {choice}",
  "Preference summary",
  "Current remembered choice; {choice} is filled in.",
);
const quitAskLabel = text(
  "askLabel",
  "Ask each time",
  "Ask option",
  "Preference that asks every time work is running.",
);
const quitCloseSettingsLabel = text(
  "closeSettingsLabel",
  "Close settings",
  "Close preference button",
  "Button that closes the preference dialog.",
);

export const QUIT_SETTINGS: readonly SettingDefinition[] = [
  quitDialogWidth,
  quitRuntimeWaitMs,
  quitRememberDefault,
  quitPrintResume,
  quitResumeLabel,
  quitTitle,
  quitBody,
  quitApprovalWait,
  quitApprovalForever,
  quitBackgroundLabel,
  quitStopLabel,
  quitRememberLabel,
  quitMarkOn,
  quitMarkOff,
  quitCancelLabel,
  quitWaiting,
  quitSettingsTitle,
  quitSettingsSummary,
  quitAskLabel,
  quitCloseSettingsLabel,
];

export interface QuitConfig {
  readonly dialogWidth: number;
  readonly runtimeWaitMs: number;
  readonly rememberDefault: boolean;
  readonly printResume: boolean;
  readonly resumeLabel: string;
  readonly title: string;
  readonly body: string;
  readonly approvalWait: string;
  readonly approvalForever: string;
  readonly backgroundLabel: string;
  readonly stopLabel: string;
  readonly rememberLabel: string;
  readonly markOn: string;
  readonly markOff: string;
  readonly cancelLabel: string;
  readonly waiting: string;
  readonly settingsTitle: string;
  readonly settingsSummary: string;
  readonly askLabel: string;
  readonly closeSettingsLabel: string;
}

type Get = <T>(definition: SettingDefinition<T>) => T;

export function quitConfig(get: Get): QuitConfig {
  return {
    dialogWidth: get(quitDialogWidth),
    runtimeWaitMs: get(quitRuntimeWaitMs),
    printResume: get(quitPrintResume),
    resumeLabel: get(quitResumeLabel),
    rememberDefault: get(quitRememberDefault),
    title: get(quitTitle),
    body: get(quitBody),
    approvalWait: get(quitApprovalWait),
    approvalForever: get(quitApprovalForever),
    backgroundLabel: get(quitBackgroundLabel),
    stopLabel: get(quitStopLabel),
    rememberLabel: get(quitRememberLabel),
    markOn: get(quitMarkOn),
    markOff: get(quitMarkOff),
    cancelLabel: get(quitCancelLabel),
    waiting: get(quitWaiting),
    settingsTitle: get(quitSettingsTitle),
    settingsSummary: get(quitSettingsSummary),
    askLabel: get(quitAskLabel),
    closeSettingsLabel: get(quitCloseSettingsLabel),
  };
}
