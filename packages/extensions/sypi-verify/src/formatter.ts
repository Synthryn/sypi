/**
 * Suggest a formatter pass in the receipt, but only when sypi-survey
 * detected one for the touched repo and it has not already run this session.
 * sypi-survey's artifact is read as a documented `~/.sypi` file contract
 * through an injectable provider. Every failure mode (not installed, no
 * survey yet, malformed JSON, no match) reads as "say nothing".
 */
import { isAbsolute, join, relative } from "node:path";
import { projectStateDir, readAtomicStateObject } from "@synthryn/sypi-coding-agent/extension-api";
import { Type } from "typebox";
import { Check } from "typebox/value";

/** The one field this extension needs from a surveyed repo. */
export interface SurveyRepo {
  root: string;
  format: string | null;
}

/**
 * Reads sypi-survey's artifact for `cwd` and returns the repos it named,
 * or `undefined` when no survey data is usable (missing, unreadable, or
 * malformed) — the sole "no data" signal a caller needs.
 */
export type SurveyToolchainProvider = (cwd: string) => SurveyRepo[] | undefined;

// Deliberately narrow: only the fields this extension reads. TypeBox objects
// are permissive by default (unknown keys pass), so the real survey.json's
// other fields (name, version, head, tree, ...) never fail this check.
const SURVEY_TOOLCHAIN_SCHEMA = Type.Object({
  repos: Type.Array(
    Type.Object({
      root: Type.String(),
      toolchain: Type.Object({
        format: Type.Union([Type.String(), Type.Null()]),
      }),
    }),
  ),
});

/** sypi-survey's artifact path: `~/.sypi/survey/<slug>/survey.json`. */
function surveyPath(cwd: string): string {
  return join(projectStateDir("survey", cwd), "survey.json");
}

/** Default provider: read sypi-survey's artifact, fail quiet on any problem. */
export const readSurveyToolchain: SurveyToolchainProvider = (cwd) => {
  let data: unknown;
  try {
    data = readAtomicStateObject(surveyPath(cwd));
  } catch {
    return undefined;
  }
  if (!Check(SURVEY_TOOLCHAIN_SCHEMA, data)) return undefined;
  return data.repos.map((r) => ({ root: r.root, format: r.toolchain.format }));
};

function absPath(file: string, cwd: string): string {
  return isAbsolute(file) ? file : join(cwd, file);
}

/** The repo whose root is the longest matching prefix of `file`, or undefined. */
function matchRepo(
  file: string,
  cwd: string,
  repos: readonly SurveyRepo[],
): SurveyRepo | undefined {
  const abs = absPath(file, cwd);
  let best: SurveyRepo | undefined;
  let bestLen = -1;
  for (const repo of repos) {
    const rel = relative(repo.root, abs);
    const inside = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
    if (inside && repo.root.length > bestLen) {
      best = repo;
      bestLen = repo.root.length;
    }
  }
  return best;
}

/**
 * Did any bash command this session run `format`? Containment, not equality:
 * bash is rewritten through rtk (`npm run format` is recorded as
 * `rtk npm run format`), and a real invocation often carries a `cd …  &&`
 * prefix or trailing flags. Whitespace is collapsed so spacing never decides.
 */
function alreadyRan(format: string, ranCommands: ReadonlySet<string>): boolean {
  const needle = format.trim().replace(/\s+/g, " ");
  if (needle === "") return false;
  for (const command of ranCommands) {
    if (command.replace(/\s+/g, " ").includes(needle)) return true;
  }
  return false;
}

/**
 * A formatter-suggestion line for the receipt, or `undefined` to say nothing.
 * Matches each changed file to its repo by longest-prefix match on the
 * surveyed roots, and suggests the repo's exact format command only when one
 * was detected and it is not already among `ranCommands` (raw bash commands
 * run this session). Every other case — no survey data, no formatter for the
 * repo, already run, no repo match — falls quiet.
 */
export function suggestFormatter(
  filesChanged: readonly string[],
  cwd: string,
  ranCommands: ReadonlySet<string>,
  survey: SurveyToolchainProvider,
): string | undefined {
  if (filesChanged.length === 0) return undefined;
  const repos = survey(cwd);
  if (repos === undefined) return undefined;

  const checked = new Set<string>();
  for (const file of filesChanged) {
    const repo = matchRepo(file, cwd, repos);
    if (repo === undefined || repo.format === null || checked.has(repo.root)) continue;
    checked.add(repo.root);
    if (!alreadyRan(repo.format, ranCommands)) {
      return `verify: files changed without running the formatter - run \`${repo.format}\``;
    }
  }
  return undefined;
}
