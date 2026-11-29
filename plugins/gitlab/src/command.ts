import { PATH } from "./config.ts";
import { GitlabError } from "./api.ts";
import type { What } from "./session.ts";

export const USAGE =
  "Use /gitlab, /gitlab issues, /gitlab pipelines, /gitlab mrs closed, /gitlab !12, /gitlab #7, /gitlab pipelines 123 or add group/name for another project";
const FILTER = /^(opened|closed|merged|all|failed|running|success|pending|canceled|manual)$/u;
const KINDS: Readonly<Record<string, What>> = {
  mr: "merge_request",
  mrs: "merge_request",
  merge_requests: "merge_request",
  issue: "issue",
  issues: "issue",
  pipeline: "pipeline",
  pipelines: "pipeline",
  ci: "pipeline",
};

export interface Words {
  /** The kind named by a word (`issues`), or by `!12` / `#7`. */
  readonly what: What | undefined;
  /** The state or pipeline status named. */
  readonly filter: string;
  readonly project: string;
  /** The number named; 0 for none (a list). */
  readonly iid: number;
}

/** `/gitlab [mrs|issues|pipelines] [state] [group/name] [!12|#7|number]`: words in any order. */
export function words(said: string): Words {
  let what: What | undefined;
  let filter = "";
  let project = "";
  let iid = 0;
  let pinned = false;
  for (const word of said.trim().split(/\s+/u).filter(Boolean)) {
    const marked = /^([!#])(\d+)$/u.exec(word);
    if (marked) {
      what = marked[1] === "!" ? "merge_request" : "issue";
      iid = Number(marked[2]);
      pinned = true;
    } else if (/^\d+$/u.test(word)) iid = Number(word);
    else if (KINDS[word]) what = pinned ? what : KINDS[word];
    else if (FILTER.test(word)) filter = word;
    else if (PATH.test(word)) project = word;
    else if (word !== "refresh") throw new GitlabError(USAGE);
  }
  return { what, filter, project, iid };
}
