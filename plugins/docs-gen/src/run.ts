import { draftApi } from "./api.ts";
import { draftChangelog } from "./changelog.ts";
import type { Configuration } from "./config.ts";
import type { Draft } from "./draft.ts";
import { draftExplain } from "./explain.ts";
import { DocsError } from "./host.ts";
import { draftReadme } from "./readme.ts";

export const MODES = ["readme", "api", "changelog-entry", "explain"] as const;
export type Mode = (typeof MODES)[number];

/** What one `/docs-gen` subcommand produced: drafts to approve, notes and a one-line summary. */
export interface Run {
  readonly mode: Mode;
  /** The path argument the run was made with. */
  readonly arg: string;
  readonly summary: string;
  readonly drafts: readonly Draft[];
  readonly notes: readonly string[];
  /** For `api`: the symbols that get a comment, as file, line, name, kind. */
  readonly symbols: readonly (readonly [string, string, string, string])[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The word a person typed for a mode, or undefined. */
export const modeOf = (word: string): Mode | undefined =>
  word === "changelog" ? "changelog-entry" : MODES.find((mode) => mode === word);

export async function execute(
  workspace: string,
  mode: Mode,
  arg: string,
  config: Configuration,
): Promise<Run> {
  switch (mode) {
    case "readme": {
      const { draft, notes } = draftReadme(workspace, arg, config);
      return { mode, arg, summary: draft.note, drafts: [draft], notes, symbols: [] };
    }
    case "changelog-entry": {
      const { draft, changes } = await draftChangelog(workspace, arg, config);
      return {
        mode,
        arg,
        summary: draft.note,
        drafts: [draft],
        notes: [
          `${plural(changes.length, "staged file")}: ${changes
            .slice(0, 6)
            .map((change) => `${change.status} ${change.path}`)
            .join(", ")}${changes.length > 6 ? ", …" : ""}.`,
        ],
        symbols: [],
      };
    }
    case "explain": {
      const { draft, notes } = draftExplain(workspace, arg, config);
      return { mode, arg, summary: draft.note, drafts: [draft], notes, symbols: [] };
    }
    case "api": {
      if (arg === "") throw new DocsError("Use /docs-gen api <file or folder in the workspace>.");
      const { drafts, collected } = draftApi(workspace, arg, config);
      const notes = [...collected.notes];
      if (collected.truncated)
        notes.push(
          `More than the limits allow: ${plural(collected.total, "undocumented symbol")} in all (settings maxFiles ${config.maxFiles}, maxSymbols ${config.maxSymbols}). Apply these, then draft again.`,
        );
      return {
        mode,
        arg,
        summary:
          drafts.length === 0
            ? `${arg}: every public symbol has a doc comment.`
            : `${arg}: ${plural(collected.total, "undocumented symbol")} in ${plural(drafts.length, "file")} drafted.`,
        drafts,
        notes,
        symbols: collected.files.flatMap((found) =>
          found.missing.map((sym): [string, string, string, string] => [
            found.sample.label,
            String(sym.line),
            sym.name,
            sym.kind,
          ]),
        ),
      };
    }
  }
}
