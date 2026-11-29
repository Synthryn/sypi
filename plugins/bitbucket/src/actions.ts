import { BitbucketError, type Bitbucket } from "./api.ts";
import type { Configuration } from "./config.ts";
import { IDLE } from "./panel.ts";
import { loadList, loadPipeline, loadPull } from "./read.ts";
import type { Opened, Session } from "./session.ts";
import { whatOf } from "./tools.ts";
import { describeApproval, describeMerge, describeRerun, type Staged } from "./writes.ts";

/** What the panel shows, read again (a list from its first page). */
export async function reload(
  api: Bitbucket,
  config: Configuration,
  session: Session,
): Promise<Opened> {
  const { opened } = session;
  if (opened?.kind === "pull") return loadPull(api, config, session.repo, opened.pull.id);
  if (opened?.kind === "pipeline") return loadPipeline(api, session.repo, opened.pipeline);
  const list = opened ?? session.list;
  return loadList(api, session, list?.what ?? session.what, list?.filter ?? "", config.panelRows);
}

/**
 * A press that moves around the panel: the view to show next, a change to put on an approval card, or a
 * notice to show. Send and Discard are the consumer's.
 */
export async function navigate(
  session: Session,
  api: Bitbucket,
  config: Configuration,
  nodeId: string,
  base: string,
): Promise<Opened | Staged | string> {
  const [kind = "", rest = ""] = nodeId.split(":");
  const { repo, opened } = session;
  const rows = config.panelRows;
  const needRepo = () => {
    if (repo === "")
      throw new BitbucketError("Name a repository first: /bitbucket workspace/repo.");
  };
  if (nodeId === "refresh") {
    if (repo === "" && session.workspace === "") throw new BitbucketError(IDLE);
    return reload(api, config, session);
  }
  if (kind === "tab" && rest) {
    const what = whatOf(rest);
    if (what === "repository") {
      if (session.workspace === "")
        throw new BitbucketError("Name a workspace first: /bitbucket repos workspace/repo.");
    } else needRepo();
    return loadList(api, session, what, "", rows);
  }
  if (kind === "state" && session.list)
    return loadList(api, session, session.list.what, rest, rows);
  if (nodeId === "back") return session.list ?? loadList(api, session, session.what, "", rows);
  if (nodeId === "more" && opened?.kind === "list" && opened.next)
    return loadList(api, session, opened.what, opened.filter, rows, opened.next);
  if (kind === "open" && opened?.kind === "list") {
    const at = Number(rest);
    if (opened.what === "repository") {
      const entry = opened.repos[at];
      if (!entry) throw new BitbucketError("That row is no longer shown.");
      session.repo = entry.name;
      session.workspace = entry.name.split("/")[0] ?? session.workspace;
      return loadList(api, session, "pull_request", "", rows);
    }
    if (opened.what === "pipeline") {
      const entry = opened.pipelines[at];
      if (!entry) throw new BitbucketError("That row is no longer shown.");
      return loadPipeline(api, repo, entry);
    }
    const entry = opened.pulls[at];
    if (!entry) throw new BitbucketError("That row is no longer shown.");
    return loadPull(api, config, repo, entry.id);
  }
  if (kind === "act" && opened?.kind === "pull") {
    const id = opened.pull.id;
    if (rest === "approve" || rest === "unapprove")
      return describeApproval(api, repo, id, rest === "unapprove", base);
    if (rest === "merge") return describeMerge(api, repo, id, {}, base);
  }
  if (nodeId === "act:rerun" && opened?.kind === "pipeline")
    return describeRerun(repo, opened.pipeline, base);
  // The client runs these itself; one that reaches the package means that setting is off.
  if (kind === "client")
    return "Your client does not run package buttons that open links: turn on Plugins > Buttons that open links.";
  throw new BitbucketError("That action is no longer available.");
}
