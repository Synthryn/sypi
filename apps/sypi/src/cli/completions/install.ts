import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { SHELLS } from "../table.ts";

export interface InstallOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Write without asking. */
  readonly yes: boolean;
  /** Whether stdin is a terminal a person can answer on. */
  readonly interactive: boolean;
  /** Asks the question and returns the answer. */
  readonly ask: (question: string) => Promise<string>;
  readonly out: (line: string) => void;
}

/** Where each shell looks for a command's completions without any rc change, bar zsh's fpath. */
export function target(shell: (typeof SHELLS)[number], env: InstallOptions["env"]): string {
  const home = env["HOME"] ?? homedir();
  switch (shell) {
    case "bash":
      return join(
        env["XDG_DATA_HOME"] ?? join(home, ".local", "share"),
        "bash-completion",
        "completions",
        "sypi",
      );
    case "zsh":
      return join(home, ".zfunc", "_sypi");
    case "fish":
      return join(
        env["XDG_CONFIG_HOME"] ?? join(home, ".config"),
        "fish",
        "completions",
        "sypi.fish",
      );
  }
}

/** Writes the script to its shell's completion file after the person agrees; 0 written, 1 not. */
export async function install(
  shell: (typeof SHELLS)[number],
  script: string,
  options: InstallOptions,
): Promise<number> {
  const path = target(shell, options.env);
  if (!options.yes && !options.interactive) {
    options.out(`Not writing ${path}: stdin is not a terminal. Run again with --yes to write it.`);
    return 1;
  }
  if (existsSync(path)) options.out(`${path} exists and will be replaced.`);
  if (!options.yes) {
    const answer = (await options.ask(`Write ${path}? [y/N] `)).trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      options.out("Nothing written.");
      return 1;
    }
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, script);
  options.out(`Wrote ${path}`);
  if (shell === "zsh") {
    options.out(
      `Add this to ~/.zshrc before compinit, then start a new shell:\n  fpath=(~/.zfunc $fpath)`,
    );
  } else {
    options.out("Start a new shell to use it.");
  }
  return 0;
}
