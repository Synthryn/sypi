/**
 * jardopi-survey/render — the survey as injected text, under a hard token cap.
 *
 * The cap is the contract: the rendered block never exceeds it. Fitting is
 * done by degrading, in order — drop skeleton depth a level at a time, then
 * drop the skeleton entirely, then trim the repo list with an honest "+N more"
 * tail. If even one repo line will not fit, nothing is injected at all rather
 * than a mangled half-block.
 */
import type { RepoSurvey, SurveyData, Toolchain, TreeEntry } from "./survey.ts";

/** The cheap tokenizer the rest of the repo uses — chars/4, never rescaled. */
const CHARS_PER_TOKEN = 4;

/** Opening tag; also the dedup marker the context hook looks for. */
export const SURVEY_MARKER = "<repo-survey";
const CLOSE_TAG = "</repo-survey>";

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Every slot stated, so "no formatter" reads as a fact rather than an omission. */
function toolchainText(toolchain: Toolchain): string {
  return [
    `format: ${toolchain.format ?? "none"}`,
    `lint: ${toolchain.lint ?? "none"}`,
    `test: ${toolchain.test ?? "none"}`,
  ].join(" · ");
}

function repoIdent(repo: RepoSurvey): string {
  if (repo.name === null) return `(no manifest, ${repo.kind})`;
  return repo.version === null ? repo.name : `${repo.name}@${repo.version}`;
}

function headText(repo: RepoSurvey): string {
  if (repo.head === null) return "no git";
  const sha = repo.head.length > 7 ? repo.head.slice(0, 7) : repo.head;
  return repo.branch === null ? `head ${sha} (detached)` : `head ${sha} (${repo.branch})`;
}

export function repoLine(repo: RepoSurvey): string {
  return `- ${repo.rel}  ${repoIdent(repo)}  ${headText(repo)}  ${toolchainText(repo.toolchain)}`;
}

/** Immediate children of `tree[index]` that the walk actually recorded. */
function listedChildren(tree: readonly TreeEntry[], index: number): number {
  const depth = tree[index]?.depth ?? 0;
  let count = 0;
  for (let i = index + 1; i < tree.length; i += 1) {
    const entry = tree[i];
    if (entry === undefined || entry.depth <= depth) break;
    if (entry.depth === depth + 1) count += 1;
  }
  return count;
}

/**
 * Skeleton lines at `maxDepth`; empty when the depth leaves nothing to show.
 * Whatever a line does not list — because the walk capped the level or because
 * this depth is the cut-off — is stated as a "+N more" count, never hidden.
 */
export function treeLines(tree: readonly TreeEntry[], maxDepth: number): string[] {
  if (maxDepth < 1) return [];
  const lines: string[] = [];
  let rootOverflow = 0;
  tree.forEach((entry, index) => {
    if (entry.depth > maxDepth) return;
    const listed = entry.depth < maxDepth ? listedChildren(tree, index) : 0;
    const hidden = Math.max(0, entry.children - listed);
    if (entry.depth === 0) {
      rootOverflow = hidden;
      return;
    }
    const indent = "  ".repeat(entry.depth);
    lines.push(`${indent}${entry.name}/${hidden > 0 ? `  +${hidden} more` : ""}`);
  });
  if (lines.length === 0) return [];
  if (rootOverflow > 0) lines.push(`  +${rootOverflow} more`);
  return [`tree (dirs, depth ${maxDepth}):`, ...lines];
}

function assemble(
  data: SurveyData,
  repos: readonly RepoSurvey[],
  hiddenRepos: number,
  treeDepth: number,
): string {
  const head = `${SURVEY_MARKER} cwd="${data.cwd}" repos="${data.repos.length}">`;
  const body: string[] = [
    "computed from the filesystem - these facts need no tool calls",
    `repos (${data.repos.length}):`,
    ...repos.map(repoLine),
  ];
  if (hiddenRepos > 0) body.push(`- +${hiddenRepos} more repo(s)`);
  body.push(...treeLines(data.tree, treeDepth));
  return [head, ...body, CLOSE_TAG].join("\n");
}

function deepest(tree: readonly TreeEntry[]): number {
  return tree.reduce((max, entry) => Math.max(max, entry.depth), 0);
}

/**
 * The injected block, guaranteed at or under `tokenCap` tokens. Returns "" when
 * even the minimum useful block would blow the cap — the caller then injects
 * nothing, which is the honest outcome of a cap that small.
 */
export function renderSurvey(data: SurveyData, tokenCap: number): string {
  const fits = (text: string): boolean => estimateTokens(text) <= tokenCap;

  for (let depth = deepest(data.tree); depth >= 0; depth -= 1) {
    const text = assemble(data, data.repos, 0, depth);
    if (fits(text)) return text;
  }
  for (let count = data.repos.length - 1; count >= 1; count -= 1) {
    const text = assemble(data, data.repos.slice(0, count), data.repos.length - count, 0);
    if (fits(text)) return text;
  }
  return "";
}
