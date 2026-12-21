import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findExecutable } from "../panes/model.ts";
import { splitArguments } from "../panes/programs.ts";

/** The program `$VISUAL` (else `$EDITOR`) names, with its arguments; undefined when neither is set. */
export function editorProgram(
  env: Readonly<Record<string, string | undefined>>,
): { readonly command: string; readonly args: readonly string[] } | undefined {
  const [command, ...args] = splitArguments(env["VISUAL"]?.trim() || env["EDITOR"]?.trim() || "");
  return command === undefined ? undefined : { command, args };
}

/** An editor program, a file holding the draft and the folder to delete when it is over. */
export interface EditSession {
  readonly command: string;
  readonly args: readonly string[];
  readonly file: string;
  readonly cwd: string;
  /** The text the editor left, without the newline editors add at the end. */
  result(): string;
  dispose(): void;
}

/** The editor to run, or the reason there is none; `what` finishes "Set $VISUAL or $EDITOR to edit ...". */
function chooseEditor(
  what: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): { readonly command: string; readonly args: readonly string[] } | string {
  const program = editorProgram(env);
  if (program === undefined) return `Set $VISUAL or $EDITOR to edit ${what} in an editor.`;
  if (!findExecutable(program.command, cwd, env["PATH"]))
    return `${program.command} was not found; check $VISUAL or $EDITOR.`;
  return program;
}

/** Writes `draft` to a private temp file; the reason it cannot be edited otherwise. */
export function startEdit(
  draft: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): EditSession | string {
  const program = chooseEditor("the draft", cwd, env);
  if (typeof program === "string") return program;
  const dir = mkdtempSync(join(tmpdir(), "sypi-draft-"));
  const file = join(dir, "draft.md");
  writeFileSync(file, draft, { mode: 0o600 });
  return {
    ...program,
    file,
    cwd,
    result: () => readFileSync(file, "utf8").replace(/\r?\n$/u, ""),
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** The editor on an existing `file`, edited in place; the reason it cannot be edited otherwise. */
export function editFile(
  file: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): EditSession | string {
  const program = chooseEditor("the file", cwd, env);
  if (typeof program === "string") return program;
  return {
    ...program,
    file,
    cwd,
    result: () => readFileSync(file, "utf8"),
    dispose: () => undefined,
  };
}
