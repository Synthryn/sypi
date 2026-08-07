const MAX_RESULT_CHARS = 16_000;
const EXEC_TIMEOUT_MS = 60_000;
const READ_OPS = ["search", "get_issue"];
const WRITE_OPS = ["create_issue", "update_issue", "transition", "comment"];
const WRITE_OP_SET = new Set(WRITE_OPS);
const LIST_FIELDS = "number,title,state,labels,assignees,updatedAt";
const VIEW_FIELDS = "number,title,state,body,labels,assignees,url,comments";

const commonProperties = {
  query: { type: "string", description: "search text (op:search)" },
  limit: { type: "number", description: "max results (op:search, default 10)" },
  id: { type: "string", description: "issue id, e.g. 42 or #42 (issue ops)" },
  title: { type: "string", description: "issue title (op:create_issue|update_issue)" },
  body: {
    type: "string",
    description: "issue body (op:create_issue|update_issue) or comment text (op:comment)",
  },
  state: { type: "string", description: 'target state, "open" or "closed" (op:transition)' },
};

function schema(ops) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["op"],
    properties: {
      op: {
        anyOf: ops.map((value) => ({ const: value, type: "string" })),
        description: "which issue-tracker operation to run",
      },
      ...commonProperties,
    },
  };
}

const PARAMETERS = schema([...READ_OPS, ...WRITE_OPS]);
const READ_ONLY_PARAMETERS = schema(READ_OPS);

export { READ_OPS, WRITE_OPS, MAX_RESULT_CHARS };

export function boundText(text) {
  return text.length <= MAX_RESULT_CHARS
    ? text
    : `${text.slice(0, MAX_RESULT_CHARS)}\n... (truncated)`;
}

export function normalizeTrackerConfig(raw) {
  const value = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
  return {
    backend:
      typeof value.backend === "string" && value.backend.trim() !== ""
        ? value.backend.trim()
        : "github",
    repo: typeof value.repo === "string" ? value.repo.trim() : "",
    readOnly: typeof value.readOnly === "boolean" ? value.readOnly : true,
  };
}

export function readTrackerConfig(ctx) {
  return normalizeTrackerConfig(ctx.readScopedSettings("tracker"));
}

export function normalizeIssueId(id) {
  const bare = id.trim().replace(/^#/, "");
  if (!/^\d+$/.test(bare))
    throw new Error(`"${id}" is not an issue number - pass numeric id, e.g. 42 or #42`);
  return bare;
}

function repoArgs(repo) {
  return repo === "" ? [] : ["--repo", repo];
}

export function ghSearchArgs(query, limit, repo = "") {
  return [
    "issue",
    "list",
    "--search",
    query,
    "--state",
    "all",
    "--limit",
    String(limit),
    "--json",
    LIST_FIELDS,
    ...repoArgs(repo),
  ];
}

export function ghViewArgs(id, repo = "") {
  return ["issue", "view", normalizeIssueId(id), "--json", VIEW_FIELDS, ...repoArgs(repo)];
}

export function ghCreateArgs(input, repo = "") {
  return ["issue", "create", "--title", input.title, "--body", input.body ?? "", ...repoArgs(repo)];
}

export function ghEditArgs(id, patch, repo = "") {
  if (patch.title === undefined && patch.body === undefined)
    throw new Error("op:update_issue requires a title or body");
  return [
    "issue",
    "edit",
    normalizeIssueId(id),
    ...(patch.title === undefined ? [] : ["--title", patch.title]),
    ...(patch.body === undefined ? [] : ["--body", patch.body]),
    ...repoArgs(repo),
  ];
}

export function ghTransitionArgs(id, state, repo = "") {
  const wanted = state.trim().toLowerCase();
  if (["close", "closed", "done"].includes(wanted))
    return ["issue", "close", normalizeIssueId(id), ...repoArgs(repo)];
  if (["open", "reopen", "reopened"].includes(wanted))
    return ["issue", "reopen", normalizeIssueId(id), ...repoArgs(repo)];
  throw new Error(`"${state}" is not an issue state here - use open or closed`);
}

export function ghCommentArgs(id, body, repo = "") {
  return ["issue", "comment", normalizeIssueId(id), "--body", body, ...repoArgs(repo)];
}

export function describeGhFailure(result) {
  const stderr = result.stderr.trim();
  const lower = stderr.toLowerCase();
  if (
    result.code === 127 ||
    lower.includes("command not found") ||
    lower.includes("enoent") ||
    lower.includes("no such file")
  )
    return "github cli (gh) is not installed - install it, then run: gh auth login";
  if (lower.includes("gh auth login"))
    return "github cli is not authenticated - run: gh auth login";
  return `gh exited ${result.code}: ${stderr === "" ? "(no stderr)" : stderr}`;
}

function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function clip(text, length) {
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}

function names(value, key) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const name = asRecord(item)?.[key];
    return typeof name === "string" && name !== "" ? [name] : [];
  });
}

function issueRow(value) {
  const issue = asRecord(value);
  if (issue === undefined || typeof issue.number !== "number" || typeof issue.title !== "string")
    return undefined;
  const parts = [
    `#${issue.number}`,
    `[${typeof issue.state === "string" ? issue.state.toLowerCase() : "?"}]`,
    clip(issue.title, 100),
  ];
  const labels = names(issue.labels, "name");
  const assignees = names(issue.assignees, "login");
  if (labels.length > 0) parts.push(labels.join(","));
  if (assignees.length > 0) parts.push(assignees.map((login) => `@${login}`).join(" "));
  return parts.join("  ");
}

function firstLine(text) {
  return (
    text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

export function renderIssueList(stdout) {
  const parsed = parseJson(stdout);
  if (!Array.isArray(parsed)) return boundText(stdout.trim());
  const rows = parsed.flatMap((item) => {
    const row = issueRow(item);
    return row === undefined ? [] : [row];
  });
  return rows.length === 0
    ? "no matching issues"
    : boundText(`${rows.length} issue(s):\n${rows.join("\n")}`);
}

export function renderIssue(stdout) {
  const issue = asRecord(parseJson(stdout));
  if (issue === undefined) return boundText(stdout.trim());
  const lines = [];
  const head = issueRow(issue);
  if (head !== undefined) lines.push(head);
  if (typeof issue.url === "string" && issue.url !== "") lines.push(issue.url);
  if (typeof issue.body === "string" && issue.body.trim() !== "")
    lines.push("", clip(issue.body.trim(), 2000));
  if (Array.isArray(issue.comments) && issue.comments.length > 0) {
    const comments = issue.comments.slice(-3).flatMap((item) => {
      const record = asRecord(item);
      const body = record?.body;
      if (typeof body !== "string") return [];
      const login = asRecord(record.author)?.login;
      return [
        `@${typeof login === "string" && login !== "" ? login : "?"}: ${clip(firstLine(body), 200)}`,
      ];
    });
    if (comments.length > 0)
      lines.push(
        "",
        `last ${comments.length} of ${issue.comments.length} comment(s):`,
        ...comments,
      );
  }
  return boundText(lines.join("\n"));
}

async function runGh(exec, args, signal) {
  const result = await exec("gh", args, signal);
  if (result.code !== 0) throw new Error(describeGhFailure(result));
  return result.stdout;
}

function createGithubBackend(exec, repo) {
  return {
    async search(query, limit, signal) {
      return renderIssueList(await runGh(exec, ghSearchArgs(query, limit, repo), signal));
    },
    async getIssue(id, signal) {
      return renderIssue(await runGh(exec, ghViewArgs(id, repo), signal));
    },
    async createIssue(input, signal) {
      const output = firstLine(await runGh(exec, ghCreateArgs(input, repo), signal));
      return output === "" ? "issue created" : `issue created - ${output}`;
    },
    async updateIssue(id, patch, signal) {
      await runGh(exec, ghEditArgs(id, patch, repo), signal);
      return `issue #${normalizeIssueId(id)} updated`;
    },
    async transition(id, state, signal) {
      const args = ghTransitionArgs(id, state, repo);
      await runGh(exec, args, signal);
      return `issue #${normalizeIssueId(id)} ${args[1] === "close" ? "closed" : "reopened"}`;
    },
    async comment(id, body, signal) {
      const output = firstLine(await runGh(exec, ghCommentArgs(id, body, repo), signal));
      return output === "" ? "comment added" : `comment added - ${output}`;
    },
  };
}

function need(value, op, name) {
  if (typeof value !== "string" || value === "") throw new Error(`op:${op} requires ${name}`);
  return value;
}

async function dispatch(config, exec, params, registeredReadOnly, signal) {
  if (registeredReadOnly || config.readOnly) {
    if (WRITE_OP_SET.has(params.op))
      throw new Error(
        `op:${params.op} is a write operation, blocked: tracker is read-only - set tracker.readOnly to false in the profile to allow writes`,
      );
  }
  if (config.backend !== "github")
    throw new Error(`unknown tracker backend "${config.backend}" - set tracker.backend to: github`);
  const backend = createGithubBackend(exec, config.repo);
  switch (params.op) {
    case "search":
      return backend.search(
        need(params.query, params.op, "query"),
        typeof params.limit === "number" ? params.limit : 10,
        signal,
      );
    case "get_issue":
      return backend.getIssue(need(params.id, params.op, "id"), signal);
    case "create_issue":
      return backend.createIssue(
        {
          title: need(params.title, params.op, "title"),
          ...(typeof params.body === "string" ? { body: params.body } : {}),
        },
        signal,
      );
    case "update_issue":
      return backend.updateIssue(
        need(params.id, params.op, "id"),
        {
          ...(typeof params.title === "string" ? { title: params.title } : {}),
          ...(typeof params.body === "string" ? { body: params.body } : {}),
        },
        signal,
      );
    case "transition":
      return backend.transition(
        need(params.id, params.op, "id"),
        need(params.state, params.op, "state"),
        signal,
      );
    case "comment":
      return backend.comment(
        need(params.id, params.op, "id"),
        need(params.body, params.op, "body"),
        signal,
      );
    default:
      throw new Error("tracker requires a valid op");
  }
}

export function trackerExec(api) {
  return async (command, args, signal) => {
    const options = { timeout: EXEC_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) };
    try {
      const result = await api.exec(command, [...args], options);
      return { stdout: result.stdout, stderr: result.stderr, code: result.code };
    } catch (error) {
      return {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        code: 127,
      };
    }
  };
}

export function setup(api, options = {}) {
  const exec = options.exec ?? trackerExec(api);
  const registration = normalizeTrackerConfig(api.readRegistrationScopedSettings("tracker"));
  api.registerTool({
    name: "tracker",
    label: "Tracker",
    description: registration.readOnly
      ? "Issue tracker through authenticated GitHub CLI — read-only: search and get_issue."
      : "Issue tracker through authenticated GitHub CLI: search, get_issue, create_issue, update_issue, transition, comment.",
    parameters: registration.readOnly ? READ_ONLY_PARAMETERS : PARAMETERS,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      try {
        const text = boundText(
          await dispatch(readTrackerConfig(ctx), exec, params, registration.readOnly, signal),
        );
        return { content: [{ type: "text", text }], details: { op: params.op } };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: boundText(error instanceof Error ? error.message : String(error)),
            },
          ],
          details: { op: typeof params?.op === "string" ? params.op : "unknown" },
          isError: true,
        };
      }
    },
  });
}

export default function tracker(api) {
  setup(api);
}
