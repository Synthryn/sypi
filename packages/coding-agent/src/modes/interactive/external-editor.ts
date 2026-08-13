import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ExternalEditorOptions {
  command: string;
  content: string;
}

export type ExternalEditorResult =
  | { status: "complete"; content: string }
  | { status: "failed"; error?: string };

/**
 * Characters a shell reads as syntax rather than as part of a file name:
 * cmd.exe's operators and escapes (`&`, `|`, `<`, `>`, `^`, `!`) plus the
 * POSIX ones (`;`, `$`, `%`, backtick, newline). Parentheses are left out
 * because Windows install paths legitimately contain them and neither shell
 * can chain a command with them alone.
 */
const SHELL_METACHARACTER = /[&|;<>^`$%!\r\n]/u;

/** Terminal notice shown while the editor owns the session input. */
export function externalEditorLaunchNotice(command: string): string {
  return `launching external editor: ${command}\nSyPi will resume when the editor exits\n`;
}

/**
 * Whether an `externalEditorCommand` is safe to launch.
 *
 * The command is parsed into an argv array without invoking a shell. On
 * Windows the editor is spawned through cmd.exe (the only way a `.cmd`/`.bat`
 * shim such as `code` resolves), and cmd.exe re-reads that argv as a command
 * line. A setting carrying `&`, `|` or a backtick would run a second command
 * there, so such a value is refused on every platform instead.
 */
export function isSpawnableEditorCommand(command: string): boolean {
  return !SHELL_METACHARACTER.test(command) && parseEditorCommand(command) !== undefined;
}

/** Reject a temporary path that cmd.exe would interpret as shell syntax. */
export function isSafeExternalEditorPath(filePath: string): boolean {
  return !SHELL_METACHARACTER.test(filePath);
}

function parseEditorCommand(command: string): string[] | undefined {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  let tokenStarted = false;

  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (character === undefined) continue;

    if (quote !== undefined) {
      if (character === quote) {
        quote = undefined;
      } else {
        current += character;
      }
      tokenStarted = true;
      continue;
    }

    if (character === '"' || character === "'") {
      quote = character;
      tokenStarted = true;
    } else if (/\s/u.test(character)) {
      if (tokenStarted) {
        args.push(current);
        current = "";
        tokenStarted = false;
      }
    } else {
      current += character;
      tokenStarted = true;
    }
  }

  if (quote !== undefined) return undefined;
  if (tokenStarted) args.push(current);
  return args;
}

export async function editInExternalEditor(
  options: ExternalEditorOptions,
): Promise<ExternalEditorResult> {
  if (!isSpawnableEditorCommand(options.command)) {
    process.stdout.write(
      `refusing to launch external editor: ${options.command} contains shell syntax\n`,
    );
    return { status: "failed" };
  }
  const directory = mkdtempSync(join(tmpdir(), "sypi-editor-"));
  const filePath = join(directory, "prompt.md");
  try {
    writeFileSync(filePath, options.content, "utf-8");
    const parsedCommand = parseEditorCommand(options.command);
    const editor = parsedCommand?.[0];
    const editorArgs = parsedCommand?.slice(1) ?? [];
    process.stdout.write(externalEditorLaunchNotice(options.command));
    if (editor === undefined || editor.length === 0) return { status: "failed" };
    if (process.platform === "win32" && !isSafeExternalEditorPath(filePath)) {
      return { status: "failed", error: "temporary editor path contains shell syntax" };
    }

    // Do not use spawnSync here. On Windows, synchronous child_process calls can keep
    // Node/libuv's console input read active after the parent pauses stdin, racing
    // vim/nvim for the console input buffer until Ctrl+C cancels the pending read.
    const launch = await new Promise<{ exitCode: number | null; error?: string }>((resolve) => {
      const args = [...editorArgs, filePath];
      let child: ChildProcess;
      if (process.platform === "win32")
        child = spawn(editor, args, { stdio: "inherit", shell: true });
      else child = spawn(editor, args, { stdio: "inherit" });
      child.on("error", (error: Error) => resolve({ exitCode: null, error: error.message }));
      child.on("close", (exitCode) => resolve({ exitCode }));
    });

    if (launch.exitCode !== 0) {
      return launch.error === undefined
        ? { status: "failed" }
        : { status: "failed", error: `could not launch external editor: ${launch.error}` };
    }

    return { status: "complete", content: readFileSync(filePath, "utf-8").replace(/\n$/, "") };
  } finally {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // Cleanup is best effort.
    }
  }
}
