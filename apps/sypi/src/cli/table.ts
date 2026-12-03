/**
 * The command line, declared once: the parser, `--help` and the shell completions all read this
 * table. Add a flag or a subcommand here and nothing else.
 */

import { HEADLESS_FLAGS } from "../headless/args.ts";

export interface FlagSpec {
  /** The long form, `--name`. */
  readonly flag: string;
  readonly short?: string;
  /** What the value is called in help; absent for a switch. */
  readonly value?: string;
  /** The value may be left out (`--continue` alone). */
  readonly optional?: true;
  /** The only values it takes. */
  readonly choices?: readonly string[];
  /** A value completed as a directory or file name. */
  readonly path?: "dir" | "file";
  /** May be given more than once. */
  readonly repeatable?: true;
  /** Belongs to headless runs (`-p`, `--mode`), whose parser is `headless/args.ts`. */
  readonly headless?: true;
  readonly summary: string;
  /** The setting id this flag overrides for this run only. */
  readonly setting?: string;
}

export interface SubcommandSpec {
  readonly name: string;
  readonly summary: string;
  readonly usage: string;
  /** The only values its argument takes, for completions. */
  readonly choices?: readonly string[];
  /** Loaded only when the subcommand runs; it returns the exit status. */
  readonly load: () => Promise<{ run(args: readonly string[]): Promise<number> }>;
}

export const SHELLS = ["bash", "zsh", "fish"] as const;

const APP_FLAGS: readonly FlagSpec[] = [
  { flag: "--help", short: "-h", summary: "Show this help and exit." },
  { flag: "--version", short: "-v", summary: "Show the version and exit." },
  {
    flag: "--continue",
    value: "id",
    optional: true,
    summary: "Continue the given session, or this workspace's last one.",
  },
  {
    flag: "--resume",
    value: "id",
    optional: true,
    summary: "Resume the given session, or pick one from the list.",
  },
  { flag: "--profile", value: "name", summary: "Start a new session under a runtime profile." },
  {
    flag: "--model",
    value: "model",
    summary:
      "Use a model by id, name, role (fast, slow, plan, vision, task, memory, commit) or search words.",
  },
  {
    flag: "--effort",
    value: "level",
    choices: ["low", "medium", "high"],
    summary: "Reasoning effort of the model, for this session.",
  },
  {
    flag: "--command-approval",
    value: "mode",
    choices: ["always-ask", "auto-approve", "approve-all"],
    setting: "runtime.commandApproval",
    summary: "How commands are approved, for this run only.",
  },
  {
    flag: "--tools",
    value: "a,b",
    setting: "tools.allowed",
    summary: "Offer the agent only these tools.",
  },
  {
    flag: "--append-instructions",
    value: "text",
    setting: "instructions.append",
    summary: "Add text after the agent's base instructions.",
  },
  {
    flag: "--set",
    value: "key=value",
    repeatable: true,
    summary: "Override one setting for this run only; nothing is saved.",
  },
  {
    flag: "--private",
    setting: "session.private",
    summary: "Do not keep this session: it is erased when SyPi closes.",
  },
  {
    flag: "--offline",
    setting: "privacy.offline",
    summary: "Block plugin network access and the version check for this run.",
  },
  { flag: "--workspace", value: "dir", path: "dir", summary: "Work in this directory." },
  { flag: "--config", value: "file", path: "file", summary: "Read settings from this one file." },
  { flag: "--state-directory", value: "dir", path: "dir", summary: "Keep runtime state here." },
  { flag: "--theme", value: "id", summary: "Use this theme for this run." },
  { flag: "--fixture-provider", summary: "Use the built-in scripted provider." },
  {
    flag: "--fixture-scenario",
    value: "name",
    choices: ["subagents", "ask", "tools", "jobs", "chain"],
    summary: "What the scripted provider does; needs --fixture-provider.",
  },
  { flag: "--fixture", value: "script", summary: "Run against a scripted fixture runtime." },
  {
    flag: "--fixture-approval",
    value: "mode",
    choices: ["auto", "manual"],
    summary: "Answer a fixture's approvals after a moment (auto) or leave them to you.",
  },
  {
    flag: "--print",
    short: "-p",
    value: "prompt",
    optional: true,
    headless: true,
    summary: "Run once without the UI; the prompt may also be piped in.",
  },
];

const APP_FLAG_NAMES = new Set(APP_FLAGS.map((spec) => spec.flag));

/** The app's flags, then the headless-only ones from the headless parser's own table. */
export const FLAGS: readonly FlagSpec[] = [
  ...APP_FLAGS,
  ...HEADLESS_FLAGS.filter((spec) => !APP_FLAG_NAMES.has(spec.flag)).map(
    ({ flag, value, summary }): FlagSpec => ({
      flag,
      ...(value === undefined ? {} : { value }),
      headless: true,
      summary,
    }),
  ),
];

export const SUBCOMMANDS: readonly SubcommandSpec[] = [
  {
    name: "acp",
    summary: "Run SyPi as an Agent Client Protocol server on stdin/stdout, for editors.",
    usage:
      "sypi acp [--model <model>] [--profile <name>]\nAlso: --config <file>, --workspace <dir>, --state-directory <dir>",
    load: () => import("./acp.ts"),
  },
  {
    name: "completions",
    summary: "Print shell completions.",
    usage: "sypi completions bash|zsh|fish",
    choices: SHELLS,
    load: () => import("./completions.ts"),
  },
  {
    name: "config",
    summary: "Read and change settings.",
    usage:
      "sypi config get <key>\nsypi config set <key> <value> [--scope global|project|profile]\nsypi config list [--changed] [prefix]\nAlso: --config <file>, --workspace <dir>",
    load: () => import("./config.ts"),
  },
  {
    name: "debug",
    summary: "Show settings and sign-in states, or write a bundle for a bug report.",
    usage:
      "sypi debug config [--all]\nsypi debug auth\nsypi debug bundle [--out <file>]\nAlso: --config <file>, --workspace <dir>, --state-directory <dir>",
    load: () => import("./debug.ts"),
  },
  {
    name: "gc",
    summary: "List stored files and old sessions past their keep time; clean up on request.",
    usage: "sypi gc [--apply]\nAlso: --config <file>, --workspace <dir>, --state-directory <dir>",
    load: () => import("./gc.ts"),
  },
  {
    name: "login",
    summary: "Sign in to a provider.",
    usage:
      "sypi login [provider] [--account <name>] [--model <id>]\nAlso: --config <file>, --workspace <dir>, --state-directory <dir>",
    load: () => import("./login.ts"),
  },
  {
    name: "logout",
    summary: "Sign out of a provider.",
    usage:
      "sypi logout [provider]\nAlso: --config <file>, --workspace <dir>, --state-directory <dir>",
    load: () => import("./logout.ts"),
  },
];
