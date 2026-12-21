import { resolveProgram } from "./compound-command.ts";

interface Wrap {
  /** Seconds of silence after which a foreground command is stopped; 0 never stops one. */
  readonly idleSeconds: number;
  /** The resolved program and its arguments placed in front of every agent command. */
  readonly prefix: readonly string[];
}

let wrap: Wrap = Object.freeze({ idleSeconds: 0, prefix: [] });

/**
 * Installs the process-wide choices; set once at start. The prefix's program is found on the PATH
 * now, so a missing one stops the start instead of running commands without it.
 */
export function setCommandWrap(next: {
  readonly idleSeconds?: number;
  readonly prefix?: readonly string[];
}): void {
  const [program, ...args] = next.prefix ?? [];
  const resolved =
    program === undefined ? undefined : resolveProgram(program, { PATH: process.env["PATH"] });
  if (program !== undefined && resolved === undefined)
    throw new Error(`runtime.commandPrefix program "${program}" was not found on the PATH`);
  wrap = Object.freeze({
    idleSeconds: next.idleSeconds ?? 0,
    prefix: resolved === undefined ? [] : [resolved, ...args],
  });
}

/** The idle limit as a runner option; empty when off or when the command may go quiet (`exempt`). */
export function idleOption(exempt: boolean): { readonly idleMs?: number } {
  return exempt || wrap.idleSeconds <= 0 ? {} : { idleMs: wrap.idleSeconds * 1000 };
}

/** The command run behind the configured prefix; unchanged when there is none. */
export function prefixed(command: {
  readonly executable: string;
  readonly argv: readonly string[];
}): { readonly executable: string; readonly argv: readonly string[] } {
  const [program, ...args] = wrap.prefix;
  return program === undefined
    ? command
    : { executable: program, argv: [...args, command.executable, ...command.argv] };
}
