import type { ModeSpec } from "./table.ts";

const WHERE = "--config-file <file>, --workspace <dir>";

export const SHELLS = ["bash", "zsh", "fish"] as const;

/** What each mode flag runs, by flag name without the dashes. */
export const MODES = {
  config: {
    usage: [
      "sypi --config get <key>",
      "sypi --config set <key> <value> [--scope global|project|profile]",
      "sypi --config list [--changed] [prefix]",
      `Also: ${WHERE}`,
    ],
    words: ["get", "set", "list"],
    flags: ["--scope", "--changed"],
    load: () => import("./config.ts"),
  },
  completions: {
    usage: [
      "sypi --completions bash|zsh|fish",
      "sypi --completions bash|zsh|fish --install [--yes]",
    ],
    words: SHELLS,
    flags: ["--install", "--yes"],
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
    flags: ["--all", "--out"],
    load: () => import("./debug.ts"),
  },
  login: {
    usage: [
      "sypi --login [provider] [--account <name>] [--model <id>]",
      `Also: ${WHERE}, --state-directory <dir>`,
    ],
    flags: ["--account", "--model"],
    load: () => import("./login.ts"),
  },
  logout: {
    usage: ["sypi --logout [provider]", `Also: ${WHERE}, --state-directory <dir>`],
    load: () => import("./logout.ts"),
  },
  gc: {
    usage: ["sypi --gc [--apply]", `Also: ${WHERE}, --state-directory <dir>`],
    flags: ["--apply"],
    load: () => import("./gc.ts"),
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
    flags: ["--model", "--profile"],
    load: () => import("./acp.ts"),
  },
} as const satisfies Record<string, ModeSpec>;
