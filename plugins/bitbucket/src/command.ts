import { BitbucketError } from "./api.ts";
import { REPO } from "./config.ts";
import type { What } from "./session.ts";

export const USAGE =
  "Use /bitbucket, /bitbucket repos, /bitbucket pipelines, /bitbucket prs merged, /bitbucket #12, /bitbucket pipelines 31 or add workspace/repo for another repository";
const FILTER = /^(open|merged|declined)$/u;
const KINDS: Readonly<Record<string, What>> = {
  repo: "repository",
  repos: "repository",
  repositories: "repository",
  pr: "pull_request",
  prs: "pull_request",
  pulls: "pull_request",
  pull_requests: "pull_request",
  pipeline: "pipeline",
  pipelines: "pipeline",
  ci: "pipeline",
};

export interface Words {
  /** The kind named by a word (`pipelines`), or by `#12`. */
  readonly what: What | undefined;
  /** The pull request state named. */
  readonly filter: string;
  readonly repo: string;
  /** The number named; 0 for none (a list). */
  readonly id: number;
}

/** `/bitbucket [repos|prs|pipelines] [open|merged|declined] [workspace/repo] [#12|number]`: words in any order. */
export function words(said: string): Words {
  let what: What | undefined;
  let filter = "";
  let repo = "";
  let id = 0;
  let pinned = false;
  for (const word of said.trim().split(/\s+/u).filter(Boolean)) {
    const marked = /^#(\d+)$/u.exec(word);
    if (marked) {
      what = "pull_request";
      id = Number(marked[1]);
      pinned = true;
    } else if (/^\d+$/u.test(word)) id = Number(word);
    else if (KINDS[word]) what = pinned ? what : KINDS[word];
    else if (FILTER.test(word)) filter = word;
    else if (REPO.test(word)) repo = word;
    else if (word !== "refresh") throw new BitbucketError(USAGE);
  }
  return { what, filter, repo, id };
}
