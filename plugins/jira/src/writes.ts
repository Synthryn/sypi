import { JiraError, type Jira } from "./api.ts";
import type { Configuration } from "./config.ts";
import { markdownToAdf } from "./markup.ts";
import { text } from "./models.ts";
import { names, str, type Args } from "./tools.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  readonly url: string;
  /** The JSON body, exactly as previewed. */
  readonly payload: Record<string, unknown>;
  /** What the server's answer says happened, in words. */
  readonly after: (answer: Record<string, unknown>) => string;
}
export const WRITES = ["jira_create", "jira_comment", "jira_transition"];

const line = (label: string, value: string) => `${label}: ${value}`;
const PROJECT = /^[A-Za-z][A-Za-z0-9_]{0,31}$/u;

/** A rich-text field's value: a document on Cloud, the text itself on Data Center. */
const body = (api: Jira, markdown: string) => (api.cloud ? markdownToAdf(markdown) : markdown);

async function createIssue(api: Jira, config: Configuration, args: Args): Promise<Staged> {
  const project = (str(args, "project") || config.project).trim().toUpperCase();
  if (!PROJECT.test(project))
    throw new JiraError(
      "Name the project key (such as ENG), or set project in the package settings.",
    );
  const summary = (str(args, "summary") ?? "").trim();
  if (summary === "") throw new JiraError("summary is required");
  const type = str(args, "type")?.trim() || config.issueType;
  const fields: Record<string, unknown> = {
    project: { key: project },
    summary,
    issuetype: { name: type },
  };
  const preview = [summary, "", line("Type", type)];
  const description = str(args, "description");
  if (description) {
    fields["description"] = body(api, description);
    preview.push("", description);
  }
  const priority = str(args, "priority");
  if (priority) {
    fields["priority"] = { name: priority };
    preview.push(line("Priority", priority));
  }
  const labels = names(args, "labels");
  if (labels?.length) {
    if (labels.some((label) => /\s/u.test(label)))
      throw new JiraError("A label cannot contain spaces.");
    fields["labels"] = labels;
    preview.push(line("Labels", labels.join(", ")));
  }
  return {
    action: "Create issue",
    target: project,
    preview: preview.join("\n"),
    url: api.url("/issue"),
    payload: { fields },
    after: (answer) => {
      const key = text(answer["key"]);
      return key ? `created ${key}` : "created";
    },
  };
}

async function transitionIssue(api: Jira, _config: Configuration, args: Args): Promise<Staged> {
  const key = (str(args, "key") ?? "").toUpperCase();
  const ref = (str(args, "transition") ?? "").trim();
  if (ref === "")
    throw new JiraError("transition is required (a name, an id or the target status)");
  const { issue } = await api.issue(key, 0);
  const found = await api.resolveTransition(key, ref);
  const lands = found.to.name || found.name;
  return {
    action: `Move ${key} to ${lands}`,
    target: `${key} · ${clipLine(issue.summary, 100)}`,
    preview: line(
      "Status",
      `${issue.status.name || "?"} → ${lands}${found.name !== lands ? ` (${found.name})` : ""}`,
    ),
    url: api.url(`/issue/${encodeURIComponent(key)}/transitions`),
    payload: { transition: { id: found.id } },
    after: () => `moved ${key} to ${lands}`,
  };
}

async function commentOn(api: Jira, _config: Configuration, args: Args): Promise<Staged> {
  const key = (str(args, "key") ?? "").toUpperCase();
  const markdown = str(args, "body") ?? "";
  if (markdown.trim() === "") throw new JiraError("body is required");
  const { issue } = await api.issue(key, 0);
  return {
    action: `Comment on ${key}`,
    target: `${key} · ${clipLine(issue.summary, 100)}${issue.url ? ` (${issue.url})` : ""}`,
    preview: markdown,
    url: api.url(`/issue/${encodeURIComponent(key)}/comment`),
    payload: { body: body(api, markdown) },
    after: () => `commented on ${key}`,
  };
}

export function describeWrite(
  tool: string,
  args: Args,
  api: Jira,
  config: Configuration,
): Promise<Staged> {
  switch (tool) {
    case "jira_create":
      return createIssue(api, config, args);
    case "jira_comment":
      return commentOn(api, config, args);
    case "jira_transition":
      return transitionIssue(api, config, args);
    default:
      throw new JiraError(`Unknown tool ${tool}`);
  }
}
