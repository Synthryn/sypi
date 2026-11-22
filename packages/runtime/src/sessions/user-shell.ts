import { shellBlock } from "./user-context.ts";

/** Output kept per command; the rest is dropped and the entry says so. */
export const MAX_SHELL_OUTPUT = 32 * 1024;
const MAX_COMMANDS = 16;
/** Command text bound; a longer line is refused before anything runs. */
export const MAX_SHELL_COMMAND = 4096;

export interface UserCommand {
  readonly id: string;
  readonly sessionId: string;
  readonly command: string;
  readonly status: "running" | "completed" | "failed" | "cancelled";
  readonly output: string;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  /** Whether the output goes to the model with the next prompt. */
  readonly addToContext: boolean;
  /** The transcript entry this one follows, so it stays between the turns it ran between. */
  readonly after: string | undefined;
  /** Whether `after` has been taken from a transcript yet. */
  readonly anchored: boolean;
  readonly sent: boolean;
}

/** A transcript row; same shape as the runtime's tool entries plus the command's own fields. */
export interface UserCommandEntry {
  readonly id: string;
  readonly kind: "tool";
  readonly status: UserCommand["status"];
  readonly title: string;
  readonly content: string;
  readonly tool: "shell";
  readonly input: string;
  readonly exitCode?: number;
  readonly durationMs?: number;
}

/** The user's own shell commands of this runtime, bounded; output is kept in memory only. */
export class UserShellLog {
  readonly #commands: UserCommand[] = [];

  start(input: Pick<UserCommand, "id" | "sessionId" | "command" | "addToContext">): void {
    this.#commands.push({
      ...input,
      after: undefined,
      anchored: false,
      status: "running",
      output: "",
      exitCode: null,
      durationMs: null,
      sent: false,
    });
    if (this.#commands.length > MAX_COMMANDS) this.#commands.shift();
  }

  #update(id: string, change: (command: UserCommand) => Partial<UserCommand>): void {
    const at = this.#commands.findIndex((command) => command.id === id);
    const found = this.#commands[at];
    if (found !== undefined) this.#commands[at] = { ...found, ...change(found) };
  }

  /** Streamed output; whatever does not fit in the cap is dropped. */
  append(id: string, text: string): void {
    this.#update(id, (command) => ({
      output: (command.output + text).slice(0, MAX_SHELL_OUTPUT),
    }));
  }

  /** Closes the command; `output`, when given, replaces what was streamed (the runtime's sanitized copy). */
  finish(
    id: string,
    result: {
      readonly status: Exclude<UserCommand["status"], "running">;
      readonly exitCode: number | null;
      readonly durationMs: number;
      readonly output?: string;
    },
  ): void {
    this.#update(id, () => ({
      status: result.status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      ...(result.output === undefined ? {} : { output: result.output.slice(0, MAX_SHELL_OUTPUT) }),
    }));
  }

  /**
   * Rows for `sessionId`, each with the entry ID it follows. A command not yet placed follows
   * `last`, the newest entry of the transcript the rows are being added to.
   */
  entries(
    sessionId: string,
    last: string | undefined,
  ): { readonly after: string | undefined; readonly entry: UserCommandEntry }[] {
    for (const command of this.#commands) {
      if (!command.anchored && command.sessionId === sessionId)
        this.#update(command.id, () => ({ after: last, anchored: true }));
    }
    return this.#commands
      .filter((command) => command.sessionId === sessionId)
      .map((command) => ({
        after: command.after,
        entry: {
          id: `shell-${command.id}`,
          kind: "tool",
          status: command.status,
          title: `$ ${command.command}`,
          content: command.output,
          tool: "shell",
          input: JSON.stringify({ command: command.command }),
          ...(command.exitCode === null ? {} : { exitCode: command.exitCode }),
          ...(command.durationMs === null ? {} : { durationMs: command.durationMs }),
        },
      }));
  }

  /**
   * Finished commands whose output the user chose to share, as context blocks for the next prompt.
   * `markSent` is called once the prompt was admitted, so each goes to the model once and a refused
   * prompt keeps them for the next try.
   */
  pendingContext(sessionId: string): { blocks: string[]; markSent: () => void } {
    const due = this.#commands.filter(
      (command) =>
        command.sessionId === sessionId &&
        command.addToContext &&
        !command.sent &&
        command.status !== "running",
    );
    return {
      blocks: due.map((command) =>
        shellBlock({
          command: command.command,
          exitCode: command.exitCode,
          output: command.output,
        }),
      ),
      markSent: () => {
        for (const command of due) this.#update(command.id, () => ({ sent: true }));
      },
    };
  }
}

/**
 * `base` with each command row placed right after the entry it follows; rows whose entry is gone
 * (or that ran before any entry existed) come first.
 */
export function placeUserCommands<T extends { readonly id: string }>(
  base: readonly T[],
  rows: readonly { readonly after: string | undefined; readonly entry: UserCommandEntry }[],
): (T | UserCommandEntry)[] {
  const known = new Set(base.map((entry) => entry.id));
  return [
    ...rows
      .filter((row) => row.after === undefined || !known.has(row.after))
      .map((row) => row.entry),
    ...base.flatMap((entry) => [
      entry,
      ...rows.filter((row) => row.after === entry.id).map((row) => row.entry),
    ]),
  ];
}
