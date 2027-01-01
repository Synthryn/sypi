import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { UsageError } from "../cli/usage.ts";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { LastingFailure } from "../../../../packages/client/src/lasting-failure.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

const MAX_BYTES = 1 << 20;

export interface TrustPrompt {
  ask(question: string): Promise<string>;
  /** A person can answer; without one an untrusted folder stops the run. */
  readonly interactive: boolean;
}

const NOBODY: TrustPrompt = { interactive: false, ask: async () => "" };

/** The trusted real paths in the user's profile; a missing or unreadable list trusts nothing. */
function trustedFolders(file: string): string[] {
  try {
    const value = readPrivateJson(file, MAX_BYTES);
    return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

/** Refuses a folder that is gone, in words; trying again does not bring it back. */
export function requireFolder(folder: string): void {
  if (statSync(folder, { throwIfNoEntry: false }) === undefined)
    throw new LastingFailure(`there is no folder at ${folder}`);
}

/**
 * With `workspace.requireTrust` on, refuses every folder the person has not trusted. Call it before
 * anything reads the folder through git, its rule files or its plugins.
 */
export async function confirmFoldersTrusted(
  required: boolean,
  home: string,
  folders: readonly string[],
  prompt: TrustPrompt = NOBODY,
): Promise<void> {
  if (!required) return;
  // Its own private folder: the home itself may have been made by hand with wider permissions.
  const file = join(home, "trust", "folders.json");
  for (const folder of folders) {
    requireFolder(folder);
    const real = realPath(folder);
    const trusted = trustedFolders(file);
    if (trusted.includes(real)) continue;
    // Quoted: a folder name may carry terminal control characters.
    const name = JSON.stringify(real);
    if (prompt.interactive) {
      const answer = await prompt.ask(
        `Do you trust the folder ${name}? Its files can steer the model and git can run programs it names. [y/N] `,
      );
      if (/^y(es)?$/iu.test(answer.trim())) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writePrivateJsonAtomic(file, [...trusted, real], MAX_BYTES);
        continue;
      }
    }
    // Someone who was just asked is at a terminal already.
    const how = prompt.interactive
      ? "start sypi in it again and answer yes"
      : "run sypi in it from a terminal and answer yes";
    throw new UsageError(
      `the folder ${name} is not trusted; ${how}, or turn workspace.requireTrust off`,
      false,
    );
  }
}
