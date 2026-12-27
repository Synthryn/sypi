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

/** The editor on `text` in a private temp file called `name`; the reason it cannot be opened otherwise. */
function editText(
  text: string,
  { what, name }: { readonly what: string; readonly name: string },
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): EditSession | string {
  const program = chooseEditor(what, cwd, env);
  if (typeof program === "string") return program;
  const dir = mkdtempSync(join(tmpdir(), "sypi-draft-"));
  const file = join(dir, name);
  writeFileSync(file, text, { mode: 0o600 });
  return {
    ...program,
    file,
    cwd,
    result: () => readFileSync(file, "utf8").replace(/\r?\n$/u, ""),
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Writes `draft` to a private temp file; the reason it cannot be edited otherwise. */
export function startEdit(
  draft: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): EditSession | string {
  return editText(draft, { what: "the draft", name: "draft.md" }, cwd, env);
}

/** The conversation as a private temp file for the editor; what is changed in it is thrown away. */
export function openConversation(
  text: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): EditSession | string {
  return editText(text, { what: "the conversation", name: "conversation.md" }, cwd, env);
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
