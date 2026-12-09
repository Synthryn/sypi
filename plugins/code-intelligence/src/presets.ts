import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, join, resolve } from "node:path";

interface Preset {
  /** The language (as `language` in tool input) this server answers. */
  language: string;
  command: string;
  args: string[];
}

/**
 * Ready-made language server launches, keyed by preset id. A language may have several candidates
 * (the first one found on this machine is offered); nothing starts without the person's consent.
 */
export const PRESETS: Record<string, Preset> = {
  go: { language: "go", command: "gopls", args: ["serve"] },
  python: { language: "python", command: "pyright-langserver", args: ["--stdio"] },
  basedpyright: {
    language: "python",
    command: "basedpyright-langserver",
    args: ["--stdio"],
  },
  pylsp: { language: "python", command: "pylsp", args: [] },
  rust: { language: "rust", command: "rust-analyzer", args: [] },
  c: { language: "c", command: "clangd", args: [] },
  cpp: { language: "cpp", command: "clangd", args: [] },
  java: { language: "java", command: "jdtls", args: [] },
  ruby: { language: "ruby", command: "ruby-lsp", args: [] },
  lua: { language: "lua", command: "lua-language-server", args: [] },
  zig: { language: "zig", command: "zls", args: [] },
  bash: { language: "bash", command: "bash-language-server", args: ["start"] },
  yaml: { language: "yaml", command: "yaml-language-server", args: ["--stdio"] },
  json: { language: "json", command: "vscode-json-language-server", args: ["--stdio"] },
  css: { language: "css", command: "vscode-css-language-server", args: ["--stdio"] },
  html: { language: "html", command: "vscode-html-language-server", args: ["--stdio"] },
};

/** The language a file is read as, by extension. */
export const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "typescript",
  ".jsx": "typescript",
  ".mjs": "typescript",
  ".cjs": "typescript",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".java": "java",
  ".rb": "ruby",
  ".lua": "lua",
  ".zig": "zig",
  ".sh": "bash",
  ".bash": "bash",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".json": "json",
  ".css": "css",
  ".html": "html",
  ".htm": "html",
};
export const languageOfFile = (file: string): string | undefined =>
  LANGUAGE_BY_EXTENSION[extname(file).toLowerCase()];

/** The `languageId` of `textDocument/didOpen` when it differs from the language key. */
export const lspLanguageId = (language: string): string =>
  language === "bash" ? "shellscript" : language;

const isExecutable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Where a repository keeps its own tool binaries, relative to the workspace. */
const LOCAL_BINARIES = ["node_modules/.bin", ".venv/bin", "venv/bin", "vendor/bin"];

/** The workspace's own binary folders that exist, searched before the machine-wide ones. */
export const localDirectories = (workspace: string): string[] =>
  LOCAL_BINARIES.map((dir) => join(workspace, dir)).filter((dir) => {
    try {
      return statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });

export const searchDirectories = (): string[] => [
  ...(process.env["PATH"] ?? "").split(delimiter).filter(Boolean),
  join(homedir(), "go", "bin"),
  join(homedir(), ".cargo", "bin"),
  join(homedir(), ".local", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];
const SEARCHED = "PATH, ~/go/bin, ~/.cargo/bin, ~/.local/bin, /opt/homebrew/bin, /usr/local/bin";

/** Whether any server for `language` is installed in `directories`. */
export const installed = (language: string, directories: readonly string[]): boolean =>
  Object.values(PRESETS).some(
    (preset) => preset.language === language && find(preset, directories) !== undefined,
  );

/** The languages that have a preset. */
export const presetLanguages = (): string[] => [
  ...new Set(Object.values(PRESETS).map((preset) => preset.language)),
];

/** A server command as a program path: absolute, relative to the workspace, or a name searched in `directories`. */
export const resolveCommand = (
  command: string,
  workspace: string,
  directories: readonly string[],
): string | undefined => {
  if (isAbsolute(command)) return isExecutable(command) ? command : undefined;
  if (command.includes("/")) {
    const path = resolve(workspace, command);
    return isExecutable(path) ? path : undefined;
  }
  return directories.map((dir) => join(dir, command)).find(isExecutable);
};

export interface PresetLaunch {
  command: string;
  args: string[];
  /** The environment a preset server runs with: where its helpers live, and a home for its caches. */
  env: Record<string, string>;
  /** Whether the user listed the preset in `serverPresets` (a standing approval) rather than it being offered. */
  listed: boolean;
}

const find = (preset: Preset, directories: readonly string[]): string | undefined =>
  directories.map((dir) => join(dir, preset.command)).find(isExecutable);
const launchOf = (
  preset: Preset,
  found: string,
  listed: boolean,
  directories: readonly string[],
): PresetLaunch => ({
  command: found,
  args: preset.args,
  env: { PATH: directories.join(delimiter), HOME: homedir() },
  listed,
});

/**
 * The preset server for `language` with its executable resolved to an absolute path. A preset the
 * user listed in `enabled` is a standing approval; otherwise, with `offer`, the first candidate
 * installed here is returned with `listed: false` so the caller asks before launching it.
 * `undefined` when the language has no usable preset.
 */
export function presetServer(
  language: string,
  enabled: readonly string[],
  offer = false,
  directories = searchDirectories(),
): PresetLaunch | undefined {
  const candidates = Object.entries(PRESETS).filter(([, preset]) => preset.language === language);
  const listed = candidates.find(([id]) => enabled.includes(id));
  const missing = (preset: Preset) =>
    new Error(
      `Unavailable: ${preset.command} is not installed (searched ${SEARCHED}); install it or set an absolute path in servers. SyPi never installs language servers`,
    );
  if (listed) {
    const found = find(listed[1], directories);
    if (!found) throw missing(listed[1]);
    return launchOf(listed[1], found, true, directories);
  }
  if (!offer) return undefined;
  for (const [, preset] of candidates) {
    const found = find(preset, directories);
    if (found) return launchOf(preset, found, false, directories);
  }
  const first = candidates[0]?.[1];
  if (!first) return undefined;
  throw new Error(
    candidates.length === 1
      ? missing(first).message
      : `Unavailable: none of ${candidates.map(([, preset]) => preset.command).join(", ")} is installed (searched ${SEARCHED}); install one or set an absolute path in servers. SyPi never installs language servers`,
  );
}
