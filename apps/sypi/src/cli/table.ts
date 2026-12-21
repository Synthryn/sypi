/**
 * The command line, declared once: the parser, `--help` and the shell completions all read this
 * table. Add a flag here and nothing else.
 *
 * Grammar:
 * - Every flag starts with `--`; the only short flags are `-h`, `-v`, `-c`, `-r`, `-p` and `-e`. Anything else on the
 *   command line is the prompt: `sypi fix the failing test` starts a session with that prompt,
 *   its words joined by single spaces. There are no bare-word subcommands.
 * - `--flag value` and `--flag=value` both work. A flag whose value is optional (`--continue`,
 *   `--resume`, `--help`) takes it ONLY as `--flag=value`, so `sypi --resume fix it` resumes from
 *   the picker with the prompt "fix it". A required value is the next token, which must not
 *   start with `--` (write `--flag=--odd` for one that does).
 * - `--` ends flag parsing: every token after it is prompt text, even one that starts with `--`.
 * - A token starting with `--` that is not a flag is an error with a "did you mean" hint, never
 *   prompt text; so is a single-dash token other than -h, -v, -c, -r, -p and -e. A non-repeatable
 *   flag given twice is an error. A negatable switch also takes `--no-<name>`, which overrides its setting to false.
 * - A mode flag (`--config`, `--completions`, `--debug`, `--login`, `--logout`, `--gc`, `--acp`)
 *   hands every token after it to the mode as its own arguments (its sub-words are never prompt
 *   text). Flags before it must be flags, and prompt words together with a mode are an error.
 *   `sypi --<mode> --help` prints that mode's usage when `--help` (or `-h`) is the first token
 *   after the mode flag; anywhere later it belongs to the mode, which may refuse it.
 * - Headless flags are valid only with `--print` or `--mode`.
 */

import { MODES, SHELLS } from "./modes.ts";
import { MAINTENANCE_FLAGS } from "./maintenance-flags.ts";
import { PLUGIN_DIR_FLAG } from "./plugin-dir-flag.ts";

export type SectionId =
  | "session"
  | "model"
  | "safety"
  | "privacy"
  | "output"
  | "tools"
  | "maintenance"
  | "editor"
  | "info";

export const SECTIONS: readonly { id: SectionId; title: string; summary: string }[] = [
  {
    id: "session",
    title: "Session and resume",
    summary: "Where the session starts and which one.",
  },
  {
    id: "model",
    title: "Model and effort",
    summary: "Which model answers and how hard it thinks.",
  },
  { id: "safety", title: "Safety and approvals", summary: "What the agent may do without asking." },
  { id: "privacy", title: "Privacy and network", summary: "What is kept and what goes online." },
  {
    id: "output",
    title: "Output and headless",
    summary: "Run without the UI and shape the output.",
  },
  { id: "tools", title: "Tools and plugins", summary: "What the agent is offered." },
  {
    id: "maintenance",
    title: "Maintenance modes",
    summary: "Settings, sign-in, cleanup, diagnostics.",
  },
  {
    id: "editor",
    title: "Editor (ACP)",
    summary: "Serve an editor over the Agent Client Protocol.",
  },
  { id: "info", title: "Info", summary: "Help and version." },
];

/** A flag only a mode takes; its value is completed like a table flag's. */
export type ModeFlag = Pick<FlagSpec, "flag" | "value" | "choices" | "path" | "summary"> & {
  /** Offered only after this: a mode word (`"word"`) or another of the mode's flags. */
  readonly needs?: "word" | `--${string}`;
};

export interface ModeSpec {
  /** Usage lines, `sypi --config get <key>` and so on. */
  readonly usage: readonly string[];
  /** The first sub-argument words, for completions. */
  readonly words?: readonly string[];
  /** The flags only this mode takes. */
  readonly flags?: readonly ModeFlag[];
  /** The flags of the table this mode also accepts (they may come before the mode flag too). */
  readonly globals?: readonly `--${string}`[];
  /** Loaded only when the mode runs; it receives the tokens after the mode flag and returns the exit status. */
  readonly load: () => Promise<{ run(args: readonly string[]): Promise<number> }>;
}

export interface FlagSpec {
  readonly flag: `--${string}`;
  /** The only short flags are -h, -v, -c, -r, -p and -e. */
  readonly short?: "-h" | "-v" | "-c" | "-r" | "-p" | "-e";
  /** Another long spelling of the same flag, for the names other agents use. */
  readonly alias?: `--${string}`;
  readonly section: SectionId;
  /** What the value is called in help; absent for a switch. */
  readonly value?: string;
  /** The value may be left out; it is then given only as `--flag=value`. */
  readonly optional?: true;
  /** The only values it takes. */
  readonly choices?: readonly string[];
  /** Completion values come from `sypi --complete-values <kind>`. */
  readonly dynamic?: "models" | "profiles" | "sessions" | "themes";
  /** A value completed as a directory or file name. */
  readonly path?: "dir" | "file";
  readonly repeatable?: true;
  /** A switch that also takes `--no-<name>`. */
  readonly negatable?: true;
  /** Shown in help. */
  readonly default?: string;
  /** The setting id this flag overrides for this run only. */
  readonly setting?: string;
  /** Valid only with `--print` or `--mode`. */
  readonly headless?: true;
  /** Not shown in help. */
  readonly hidden?: true;
  readonly summary: string;
  /** Longer text for `--help=<flag>`. */
  readonly detail?: string;
  /** This flag starts a mode. */
  readonly mode?: ModeSpec;
}

export { SHELLS };

export const FLAGS: readonly FlagSpec[] = [
  // Session and resume
  {
    flag: "--continue",
    short: "-c",
    section: "session",
    value: "id",
    optional: true,
    dynamic: "sessions",
    summary: "Continue the given session, or this workspace's last one.",
    detail: "Give the session as --continue=<id>; alone it continues the last session.",
  },
  {
    flag: "--resume",
    short: "-r",
    alias: "--session",
    section: "session",
    value: "id",
    optional: true,
    dynamic: "sessions",
    summary: "Resume the given session, or pick one from the list.",
    detail: "Give the session as --resume=<id>; alone it opens the session list.",
  },
  {
    flag: "--profile",
    section: "session",
    value: "name",
    dynamic: "profiles",
    summary: "Start a new session under a runtime profile.",
  },
  {
    flag: "--workspace",
    alias: "--cwd",
    section: "session",
    value: "dir",
    path: "dir",
    summary: "Work in this directory.",
  },
  {
    flag: "--add-dir",
    section: "session",
    value: "dir",
    path: "dir",
    repeatable: true,
    summary: "Add this directory to the workspace, as /add-dir does.",
    detail:
      "Added directories are kept for the workspace, like /add-dir: remove one with /remove-dir.",
  },
  {
    flag: "--fork",
    section: "session",
    value: "id",
    dynamic: "sessions",
    summary: "Start a new session forked from the last reply of this session.",
  },
  {
    flag: "--state-directory",
    section: "session",
    value: "dir",
    path: "dir",
    summary: "Keep runtime state here.",
  },
  {
    flag: "--config-file",
    section: "session",
    value: "file",
    path: "file",
    summary: "Read settings from this one file.",
  },
  {
    flag: "--set",
    section: "session",
    value: "key=value",
    repeatable: true,
    summary: "Override one setting for this run only; nothing is saved.",
  },
  {
    flag: "--theme",
    detail: "Does not change the saved theme; set that with --config set theme.id <id>.",
    section: "session",
    value: "id",
    dynamic: "themes",
    setting: "theme.id",
    summary: "Use this theme for this run.",
  },
  // Model and effort
  {
    flag: "--model",
    section: "model",
    value: "model",
    dynamic: "models",
    summary:
      "Use a model by id, name, role (fast, slow, plan, vision, task, memory, commit) or search words.",
  },
  {
    flag: "--effort",
    section: "model",
    value: "level",
    choices: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    summary: "Reasoning effort of the model, for this session.",
    detail: "Any level the chosen model lists; a level it does not take is refused with its own.",
  },
  {
    flag: "--append-instructions",
    section: "model",
    value: "text",
    setting: "instructions.append",
    summary: "Add text after the agent's base instructions.",
  },
  {
    flag: "--system-prompt",
    section: "model",
    value: "text|file",
    setting: "context.basePrompt",
    summary: "Replace the agent's base instructions with this text, or with the file of that name.",
  },
  // Safety and approvals
  {
    flag: "--command-approval",
    default: "always-ask",
    section: "safety",
    value: "mode",
    choices: ["always-ask", "auto-approve", "approve-all"],
    setting: "runtime.commandApproval",
    summary: "How commands are approved, for this run only.",
  },
  {
    flag: "--allow",
    section: "safety",
    value: "tool",
    repeatable: true,
    headless: true,
    summary: "Allow this tool's approvals once in a headless run.",
  },
  // Privacy and network
  {
    flag: "--private",
    default: "off",
    section: "privacy",
    negatable: true,
    setting: "session.private",
    summary: "Do not keep this session: it is erased when SyPi closes.",
  },
  {
    flag: "--offline",
    default: "off",
    section: "privacy",
    negatable: true,
    setting: "privacy.offline",
    summary: "Block plugin network access and the version check for this run.",
  },
  // Output and headless
  {
    flag: "--print",
    short: "-p",
    detail:
      "Prompt words come first, then anything piped on stdin. Pair it with --json for a single JSON object.",
    section: "output",
    summary: "Run once without the UI: the prompt words, then piped input, are the prompt.",
  },
  {
    flag: "--mode",
    section: "output",
    value: "ndjson",
    choices: ["ndjson"],
    summary: "ndjson: the machine protocol on stdin and stdout.",
  },
  {
    flag: "--json",
    section: "output",
    headless: true,
    summary: "Print one JSON object instead of the text.",
  },
  { flag: "--color", section: "output", headless: true, summary: "Colour the error line." },
  {
    flag: "--print-thoughts",
    section: "output",
    headless: true,
    summary: "Show the model's reasoning (stderr, or thinking events).",
  },
  {
    flag: "--wait-async",
    section: "output",
    headless: true,
    summary: "Stay until background jobs and the runs they start are over.",
  },
  {
    flag: "--max-time",
    section: "output",
    value: "seconds",
    headless: true,
    summary: "Stop a run that lasts longer.",
  },
  {
    flag: "--max-cost",
    section: "output",
    value: "usd",
    headless: true,
    summary: "Stop once the session has spent this much.",
  },
  {
    flag: "--warn-cost",
    section: "output",
    value: "usd",
    headless: true,
    summary: "Warn once when the session has spent this much.",
  },
  {
    flag: "--output-schema",
    section: "output",
    value: "file[:strict|lenient]",
    headless: true,
    detail:
      "A JSON Schema file the final answer must match; the answer is parsed as JSON first. :lenient warns on stderr and still exits 0; strict (the default, or :strict) exits 1.",
    summary: "Check the final answer against a JSON Schema.",
  },
  // Tools and plugins
  {
    flag: "--tools",
    section: "tools",
    value: "a,b",
    setting: "tools.allowed",
    summary: "Offer the agent only these tools.",
  },
  PLUGIN_DIR_FLAG,
  { flag: "--fixture-provider", section: "tools", summary: "Use the built-in scripted provider." },
  {
    flag: "--fixture-scenario",
    section: "tools",
    value: "name",
    choices: ["subagents", "ask", "tools", "jobs", "chain", "mockup"],
    summary: "What the scripted provider does; needs --fixture-provider.",
  },
  {
    flag: "--fixture",
    section: "tools",
    value: "script",
    summary: "Run against a scripted fixture runtime.",
  },
  {
    flag: "--fixture-approval",
    section: "tools",
    value: "mode",
    choices: ["auto", "manual"],
    summary: "Answer a fixture's approvals after a moment (auto) or leave them to you.",
  },
  // Maintenance modes
  ...MAINTENANCE_FLAGS,
  {
    flag: "--complete-values",
    section: "maintenance",
    hidden: true,
    summary: "Print the values a completion offers, one per line.",
    mode: MODES["complete-values"],
  },
  // Editor
  {
    flag: "--acp",
    section: "editor",
    summary: "Run SyPi as an Agent Client Protocol server on stdin/stdout, for editors.",
    mode: MODES["acp"],
  },
  // Info
  {
    flag: "--help",
    short: "-h",
    section: "info",
    value: "flag",
    optional: true,
    summary: "Show this help and exit; --help=<flag> explains one flag.",
  },
  { flag: "--version", short: "-v", section: "info", summary: "Show the version and exit." },
];
