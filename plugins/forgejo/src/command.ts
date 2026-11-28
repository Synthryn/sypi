import { REPOSITORY, type Configuration } from "./config.ts";

export const USAGE =
  "Use /forge [pulls|issues|runs|status] [open|closed|all] [owner/name] [number], or /forge <link to a pull request or issue>";

/** What `/forge ...` asks for. */
export interface Ask {
  readonly repository: string | undefined;
  /** A list tab, an item, or the status line only. */
  readonly show:
    | { kind: "list"; tab: "pulls" | "issues" | "runs"; state: string }
    | { kind: "item"; item: "pull" | "issue" | "run"; id: number }
    | { kind: "status" };
}

const TABS: Record<string, "pulls" | "issues" | "runs"> = {
  pulls: "pulls",
  pull: "pulls",
  pr: "pulls",
  prs: "pulls",
  issues: "issues",
  issue: "issues",
  runs: "runs",
  run: "runs",
  actions: "runs",
};
const ITEM = { pulls: "pull", issues: "issue", runs: "run" } as const;

/** A link to a pull request or issue on the configured host: its repository, kind and number. */
export function parseLink(word: string, config: Configuration) {
  if (!URL.canParse(word)) return undefined;
  const url = new URL(word);
  if (url.origin !== new URL(config.baseUrl).origin) return undefined;
  const found = /^\/([^/]+\/[^/]+)\/(pulls|issues)\/(\d+)\/?$/u.exec(url.pathname);
  if (!found?.[1] || !REPOSITORY.test(found[1])) return undefined;
  return {
    repository: found[1],
    item: found[2] === "pulls" ? ("pull" as const) : ("issue" as const),
    id: Number(found[3]),
  };
}

/** Reads the words of `/forge`; undefined when they make no sense. */
export function parseCommand(argument: string, config: Configuration): Ask | undefined {
  const words = argument.split(/\s+/u).filter((word) => word !== "");
  let repository: string | undefined;
  let tab: "pulls" | "issues" | "runs" | undefined;
  let state = "open";
  let status = false;
  let id: number | undefined;
  for (const word of words) {
    const lower = word.toLowerCase();
    const link = parseLink(word, config);
    if (link)
      return { repository: link.repository, show: { kind: "item", item: link.item, id: link.id } };
    if (REPOSITORY.test(word)) repository = word;
    else if (lower === "status") status = true;
    else if (Object.hasOwn(TABS, lower)) tab = TABS[lower];
    else if (lower === "open" || lower === "closed" || lower === "all") state = lower;
    else if (/^#?\d+$/u.test(word)) id = Number(word.replace("#", ""));
    else return undefined;
  }
  if (status) return { repository, show: { kind: "status" } };
  if (id !== undefined)
    return { repository, show: { kind: "item", item: ITEM[tab ?? "pulls"], id } };
  return { repository, show: { kind: "list", tab: tab ?? "pulls", state } };
}
