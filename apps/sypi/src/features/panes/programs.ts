import type { PaneKind, PanesConfig } from "../../config/domains/panes.ts";

/** What a pane runs, as its settings resolve. */
export interface PaneProgram {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly title: string;
  readonly installHint: string;
}

/** Settings text holding arguments: split on spaces, `"` or `'` keeping words together. */
export function splitArguments(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

/** The program of a built-in kind, from its own settings. */
export function builtinProgram(panes: PanesConfig, kind: PaneKind): PaneProgram {
  const cfg = panes.kinds[kind];
  return { ...cfg, args: splitArguments(cfg.args) };
}

/**
 * The program the person set for a kind a package declared: `panes.programs` holds
 * `kind=command arguments` entries separated by a lone `;`. A kind that is not listed has none.
 */
function listedProgram(programs: string, kind: string): PaneProgram | undefined {
  const entries: string[][] = [[]];
  for (const word of splitArguments(programs))
    if (word === ";") entries.push([]);
    else entries.at(-1)?.push(word);
  for (const [head = "", ...args] of entries) {
    const at = head.indexOf("=");
    if (at <= 0 || head.slice(0, at) !== kind) continue;
    const command = head.slice(at + 1);
    return command === "" ? undefined : { command, args, cwd: "", title: kind, installHint: "" };
  }
  return undefined;
}

/**
 * The program for `kind`: a built-in's own settings when the official panes package asks, else the
 * person's `panes.programs` entry. Another package that names `lazygit` gets no built-in program.
 */
export function kindConfig(
  panes: PanesConfig,
  kind: string,
  official: boolean,
): PaneProgram | undefined {
  return official && Object.hasOwn(panes.kinds, kind)
    ? builtinProgram(panes, kind as PaneKind)
    : listedProgram(panes.programs, kind);
}
