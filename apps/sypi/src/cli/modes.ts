import type { ModeSpec } from "./table.ts";

const WHERE = "--config-file <file>, --workspace <dir>";
const WHERE_FLAGS = ["--config-file", "--workspace"] as const;
const STATE_FLAGS = [...WHERE_FLAGS, "--state-directory"] as const;

export const SHELLS = ["bash", "zsh", "fish"] as const;

export const MODES = {
  config: {
    usage: [
      "sypi --config get <key>",
      "sypi --config set <key> <value> [--scope global|project|profile]",
      "sypi --config list [--changed] [prefix]",
      `Also: ${WHERE}`,
    ],
    words: ["get", "set", "list"],
    flags: [
      {
        flag: "--scope",
        value: "scope",
        choices: ["global", "project", "profile"],
        summary: "set: which settings file to write (default global).",
      },
      { flag: "--changed", summary: "list: only the settings that differ from their default." },
    ],
    globals: WHERE_FLAGS,
    load: () => import("./config.ts"),
  },
  completions: {
    usage: [
      "sypi --completions bash|zsh|fish",
      "sypi --completions bash|zsh|fish --install [--yes]",
    ],
    words: SHELLS,
    flags: [
      {
        flag: "--install",
        needs: "word",
        summary: "Write the script to the shell's completion directory.",
      },
      { flag: "--yes", needs: "--install", summary: "With --install: write without asking." },
    ],
    load: () => import("./completions.ts"),
  },
  debug: {
    usage: [
      "sypi --debug config [--all]",
      "sypi --debug auth",
      "sypi --debug bundle [--out <file>]",
      `Also: ${WHERE}, --state-directory <dir>`,
    ],
    words: ["config", "auth", "bundle"],
    flags: [
      { flag: "--all", summary: "config: include settings left at their default." },
      {
        flag: "--out",
        value: "file",
        path: "file",
        summary: "bundle: write the bundle to this file.",
      },
    ],
    globals: STATE_FLAGS,
    load: () => import("./debug.ts"),
  },
  login: {
    usage: [
      "sypi --login [provider] [--account <name>] [--model <id>]",
      `Also: ${WHERE}, --state-directory <dir>`,
    ],
    flags: [{ flag: "--account", value: "name", summary: "Name the account to sign in to." }],
    globals: [...STATE_FLAGS, "--model"],
    load: () => import("./login.ts"),
  },
  logout: {
    usage: ["sypi --logout [provider [account]]", `Also: ${WHERE}, --state-directory <dir>`],
    globals: STATE_FLAGS,
    load: () => import("./logout.ts"),
  },
  gc: {
    usage: ["sypi --gc [--apply]", `Also: ${WHERE}, --state-directory <dir>`],
    flags: [{ flag: "--apply", summary: "Delete what the dry run lists." }],
    globals: STATE_FLAGS,
    load: () => import("./gc.ts"),
  },
  doctor: {
    usage: ["sypi --doctor [--fix]", `Also: ${WHERE}, --state-directory <dir>`],
    flags: [{ flag: "--fix", summary: "Close cut-off turns and rebuild a damaged journal." }],
    globals: STATE_FLAGS,
    load: () => import("./doctor.ts"),
  },
  credentials: {
    usage: [
      "sypi --credentials prune [--apply [--include-unlabeled]]",
      `Also: ${WHERE}, --state-directory <dir>`,
    ],
    words: ["prune"],
    flags: [
      { flag: "--apply", summary: "Delete the orphaned credentials the dry run lists." },
      {
        flag: "--include-unlabeled",
        summary: "With --apply: also delete credentials saved before SyPi recorded their home.",
      },
    ],
    globals: STATE_FLAGS,
    load: () => import("./credentials.ts"),
  },
  uninstall: {
    usage: [
      "sypi --uninstall [--apply [--confirm uninstall]] [--include-workspaces]",
      `Also: ${WHERE}, --state-directory <dir>`,
    ],
    flags: [
      { flag: "--apply", summary: "Delete what the dry run lists, after you type uninstall." },
      {
        flag: "--confirm",
        value: "word",
        summary: "uninstall: confirm without a prompt, for scripts and non-terminals.",
      },
      {
        flag: "--include-workspaces",
        summary: "Also delete the .sypi folder in each workspace SyPi has opened.",
      },
    ],
    globals: STATE_FLAGS,
    load: () => import("./uninstall.ts"),
  },
  pack: {
    usage: ["sypi --pack <session-id> <file>", `Also: ${WHERE}, --state-directory <dir>`],
    globals: STATE_FLAGS,
    load: () => import("./pack.ts"),
  },
  unpack: {
    usage: ["sypi --unpack <file> [--yes]", `Also: ${WHERE}, --state-directory <dir>`],
    flags: [{ flag: "--yes", summary: "Import without asking." }],
    globals: STATE_FLAGS,
    load: () => import("./pack.ts").then((module) => ({ run: module.runUnpack })),
  },
  "import-history": {
    usage: [
      "sypi --import-history [--profile <id>] <claude-code|codex|opencode|omp|dsh> <session-file>",
      `Also: ${WHERE}, --state-directory <dir>`,
    ],
    flags: [
      { flag: "--profile", value: "id", summary: "The profile that may read the imported copy." },
    ],
    globals: STATE_FLAGS,
    load: () => import("./import-history.ts"),
  },
  models: {
    usage: ["sypi --models [search]", `Also: ${WHERE}, --state-directory <dir>`],
    globals: STATE_FLAGS,
    load: () => import("./models.ts"),
  },
  plugin: {
    usage: [
      "sypi --plugin install <source> | list | remove <id>",
      `Also: ${WHERE}, --state-directory <dir>`,
    ],
    globals: STATE_FLAGS,
    load: () => import("./plugin.ts"),
  },
  update: {
    usage: ["sypi --update [--check]"],
    flags: [{ flag: "--check", summary: "Only look; never offer to run the upgrade." }],
    load: () => import("./update.ts"),
  },
  "complete-values": {
    usage: ["sypi --complete-values models|profiles|sessions|themes"],
    words: ["models", "profiles", "sessions", "themes"],
    load: () => import("./complete-values.ts"),
  },
  acp: {
    usage: [
      "sypi --acp [--model <model>] [--profile <name>]",
      `Also: ${WHERE}, --state-directory <dir>`,
    ],
    globals: [...STATE_FLAGS, "--model", "--profile"],
    load: () => import("./acp.ts"),
  },
} as const satisfies Record<string, ModeSpec>;
