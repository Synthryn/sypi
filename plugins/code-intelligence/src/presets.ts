import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** Ready-made language server launches, keyed by language id. Nothing starts until the user lists the id in `serverPresets`. */
export const PRESETS: Record<string, { command: string; args: string[] }> = {
  go: { command: "gopls", args: ["serve"] },
  python: { command: "pyright-langserver", args: ["--stdio"] },
  rust: { command: "rust-analyzer", args: [] },
  c: { command: "clangd", args: [] },
  cpp: { command: "clangd", args: [] },
};

const isExecutable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const searchDirectories = (): string[] => [
  ...(process.env["PATH"] ?? "").split(delimiter).filter(Boolean),
  join(homedir(), "go", "bin"),
  join(homedir(), ".cargo", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

/**
 * The enabled preset for `language` with its executable resolved to an absolute path (the owned
 * session runs it with an empty environment), or `undefined` when the user did not enable it.
 */
export function presetServer(
  language: string,
  enabled: readonly string[],
  directories = searchDirectories(),
): { command: string; args: string[] } | undefined {
  const preset = PRESETS[language];
  if (!preset || !enabled.includes(language)) return undefined;
  const found = directories.map((dir) => join(dir, preset.command)).find(isExecutable);
  if (!found)
    throw new Error(
      `Unavailable: ${preset.command} is not installed (searched PATH, ~/go/bin, ~/.cargo/bin, /opt/homebrew/bin, /usr/local/bin); install it or set an absolute path in servers`,
    );
  return { command: found, args: preset.args };
}
