import {
  boolSetting,
  choiceSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Copy" } as const;
const TOOLBAR = { tab: "Interface", group: "Code block toolbar" } as const;

const COPY_TEXT = textTable("copy", UI, {
  hunk: [
    "copy hunk {n}",
    "Copy hunk button",
    "Button under an edit's diff that copies the new text of one hunk, without markers; {n} counts from 1. Empty leaves the buttons out.",
  ],
});

const TOOLBAR_TEXT = textTable("copy", TOOLBAR, {
  code: [
    "Copy",
    "Copy button",
    "Toolbar button that copies one fenced code block exactly; {n} counts from 1 and {language} is the fence's language. Empty leaves the button out.",
  ],
  codeRun: [
    "Run",
    "Run button",
    "Toolbar button of a shell block that runs it as your own shell command (or puts it in the prompt, see Run mode). Empty leaves the button out.",
  ],
  codeApply: [
    "Apply",
    "Apply button",
    "Toolbar button of a block that names a file (fence info such as path=src/a.ts, or the line above it) and asks the assistant to apply it there. Empty leaves the button out.",
  ],
  codeSave: [
    "Save",
    "Save button",
    "Toolbar button that saves the block as a file you name. Empty leaves the button out.",
  ],
  codeOpen: [
    "Open",
    "Open button",
    "Toolbar button that opens the block in the editor pane. Empty leaves the button out.",
  ],
  applyPrompt: [
    "Apply this change to {path}:\n\n```{language}\n{code}\n```",
    "Apply instruction",
    "What the Apply button puts in the prompt for you to send; {path}, {language} and {code} come from the block.",
  ],
  runBusy: [
    "The prompt already holds text; send or clear it, then run the command.",
    "Run refused (prompt in use)",
    "Said when the Run button would put a command in a prompt that already holds text.",
  ],
  runOff: [
    "Shell commands are turned off (composer.shellEnabled).",
    "Run refused (shell off)",
    "Said when the Run button is pressed while the prompt's shell prefix is turned off.",
  ],
  toolbarLabel: ["Code actions", "Toolbar name", "Accessible name of the toolbar."],
});

const toolbar = choiceSetting({
  id: "copy.toolbar",
  default: "hover",
  options: ["hover", "focus", "always", "off"] as const,
  description:
    "When a code block in a reply shows its toolbar: hover (while the pointer is over the block, or it has keyboard focus), focus (only while the block has keyboard focus), always, or off. Unless always or off, Tab stops on each block.",
  ui: { ...TOOLBAR, label: "Show the toolbar" },
});
const items = textSetting({
  id: "copy.toolbarItems",
  default: "code.copy,code.run,code.apply,code.save,code.open",
  empty: true,
  description:
    "Which buttons the toolbar offers and in what order, as a comma-separated list of menu item ids: code.copy, code.run, code.apply, code.save, code.open, or the id of an item a package adds to code blocks. A button that does not apply to a block (Run on a block that is not a shell script, Apply on one that names no file) is left out.",
  ui: { ...TOOLBAR, label: "Buttons" },
});
const align = choiceSetting({
  id: "copy.toolbarAlign",
  default: "end",
  options: ["start", "end"] as const,
  description: "Which side of the block the toolbar sits on.",
  ui: { ...TOOLBAR, label: "Toolbar side" },
});
const reserve = boolSetting({
  id: "copy.toolbarReserveRow",
  default: true,
  description:
    "Keep the row above a code block free while the toolbar is hidden (and no language is named there) so the reply does not jump when it appears. Off uses no space until the toolbar shows.",
  ui: { ...TOOLBAR, label: "Reserve the toolbar's row" },
});
const showLanguage = boolSetting({
  id: "copy.showLanguage",
  default: true,
  description:
    "Name the fence's language at the start of the row above each code block. Off leaves the row to the toolbar.",
  ui: { ...TOOLBAR, label: "Show the language" },
});
const runMode = sensitive(
  choiceSetting({
    id: "copy.runMode",
    default: "insert",
    options: ["insert", "run"] as const,
    description:
      "What Run does: insert puts the command in the prompt behind the shell prefix for you to check and send; run starts it at once as your own shell command, under the same approvals as any command.",
    ui: { ...TOOLBAR, label: "Run mode" },
  }),
);
const shellLanguages = textSetting({
  id: "copy.shellLanguages",
  default: "sh,bash,zsh,fish,shell,console,shell-session,terminal",
  empty: true,
  description:
    "Fence languages that count as shell scripts and get a Run button, comma-separated and lowercase. Empty gives no block a Run button.",
  ui: { ...TOOLBAR, label: "Shell languages" },
});

export const COPY_SETTINGS: readonly SettingDefinition[] = [
  ...Object.values(COPY_TEXT),
  ...Object.values(TOOLBAR_TEXT),
  toolbar,
  items,
  align,
  reserve,
  showLanguage,
  runMode,
  shellLanguages,
];

export interface CopyConfig extends TextValues<typeof COPY_TEXT>, TextValues<typeof TOOLBAR_TEXT> {
  readonly toolbar: "hover" | "focus" | "always" | "off";
  readonly toolbarItems: string;
  readonly toolbarAlign: "start" | "end";
  readonly toolbarReserveRow: boolean;
  readonly showLanguage: boolean;
  readonly runMode: "insert" | "run";
  readonly shellLanguages: string;
}

export function copyConfig(get: <T>(definition: SettingDefinition<T>) => T): CopyConfig {
  return {
    ...textValues(COPY_TEXT, get),
    ...textValues(TOOLBAR_TEXT, get),
    toolbar: get(toolbar),
    toolbarItems: get(items),
    toolbarAlign: get(align),
    toolbarReserveRow: get(reserve),
    showLanguage: get(showLanguage),
    runMode: get(runMode),
    shellLanguages: get(shellLanguages),
  };
}
