import type { Configuration } from "./config.ts";
import {
  ICON,
  LABEL,
  STATES,
  TONE,
  age,
  clip,
  oneLine,
  type Action,
  type Deployment,
  type Listing,
  type Project,
  type ProviderId,
} from "./models.ts";
import {
  badgesNode,
  button,
  choice,
  codeNode,
  group,
  input,
  tableNode,
  text,
  type Drawn,
  type Node,
} from "./nodes.ts";

/** A change staged for the person's approval; nothing is sent until they press Approve. */
export interface Staged {
  readonly action: Action;
  readonly project: Project;
  readonly deployment: Deployment;
}
export interface LogView {
  readonly lines: readonly string[];
  /** Lines that matched the search, before the tail was taken. */
  readonly matched: number;
  readonly truncated: boolean;
}

/** What the panel draws; the session builds it from its choices and the last answers. */
export interface View {
  readonly config: Configuration;
  readonly drawn: Drawn;
  readonly now: number;
  readonly notice: string;
  readonly projects: readonly Project[];
  readonly project: Project | undefined;
  readonly cli: Readonly<Record<ProviderId, boolean>>;
  readonly listing: Listing | undefined;
  readonly error: string;
  readonly selected: Deployment | undefined;
  readonly logs: LogView | undefined;
  readonly search: string;
  readonly staged: Staged | undefined;
  /** The actions the provider of the project can run. */
  readonly actions: readonly Action[];
}

export const IDLE =
  "Use /deploy to see recent deployments of the projects in this workspace (Vercel, Netlify, Fly.io, Cloudflare Pages).";
export const SEARCH_BYTES = 200;
/** A button id is at most 240 bytes. */
const ID_BYTES = 240;

export const projectKey = (p: Project) => `${p.provider}:${p.name}`;
export const ACTION_LABEL: Readonly<Record<Action, string>> = {
  promote: "Promote to production",
  rollback: "Roll back to this",
  redeploy: "Redeploy",
};

/** The sentence the person approves: what is sent, to what, on which project. */
export function approvalText(staged: Staged): string {
  const { action, project, deployment: d } = staged;
  const what =
    action === "redeploy"
      ? `Redeploy ${d.label}`
      : action === "promote"
        ? `Promote ${d.label} to production`
        : `Roll production back to ${d.label}`;
  const from = [d.branch, d.commit].filter(Boolean).join(" @ ");
  return `${what} on ${LABEL[project.provider]} · ${project.name}${from === "" ? "" : ` (${from})`}.`;
}

const facts = (d: Deployment, now: number) =>
  [
    `${d.label}${d.target === "" ? "" : ` · ${d.target}`}`,
    [d.branch, d.commit].filter(Boolean).join(" @ "),
    oneLine(d.message),
    d.created > 0 ? `${age(d.created, now)} ago` : "",
  ]
    .filter(Boolean)
    .join("\n");

function detail(view: View, d: Deployment): Node {
  const nodes: Node[] = [
    badgesNode(
      "detail-badges",
      [
        { label: `${ICON[d.state]} ${d.state}`, tone: TONE[d.state] },
        ...(d.target === ""
          ? []
          : [
              {
                label: d.target,
                tone: d.target === "production" ? ("warning" as const) : ("neutral" as const),
              },
            ]),
      ],
      view.drawn,
    ),
    text("detail-facts", facts(d, view.now)),
  ];
  if (d.url !== "") {
    nodes.push(text("detail-url", d.url));
    const copy = `client:copy:${d.url}`;
    if (Buffer.byteLength(copy) <= ID_BYTES) nodes.push(button(copy, "Copy URL"));
    const open = `client:open:${d.url}`;
    if (d.url.startsWith("https://") && Buffer.byteLength(open) <= ID_BYTES)
      nodes.push(button(open, "Open"));
  }
  if (view.staged) {
    nodes.push(
      text("approval", `Approve: ${approvalText(view.staged)}`),
      button("approve", "Approve"),
      button("cancel", "Cancel"),
    );
  } else
    for (const action of view.actions) nodes.push(button(`act:${action}`, ACTION_LABEL[action]));
  nodes.push(
    input("search", "Search the log (Enter filters, empty clears)", view.search, SEARCH_BYTES),
  );
  const logs = view.logs;
  if (logs !== undefined) {
    nodes.push(
      logs.lines.length === 0
        ? text(
            "log-empty",
            view.search === "" ? "The log is empty." : `No log line contains “${view.search}”.`,
          )
        : codeNode("log", logs.lines.join("\n"), view.drawn),
      text(
        "log-note",
        [
          `${logs.lines.length} of ${logs.matched} lines`,
          logs.truncated
            ? "the host cut the response at its size cap, so older lines are missing"
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
  }
  return group("detail", clip(`${d.label} ${d.state}`, 120), nodes);
}

export function panelChildren(view: View): Node[] {
  const { project, listing, config, drawn } = view;
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", clip(view.notice, 600)));
  if (project === undefined) {
    out.push(
      text(
        "none",
        "No deployment project found. The panel reads vercel.json or .vercel/project.json, netlify.toml or .netlify/state.json, fly.toml and a Pages wrangler.toml in the workspace; list others under projects in the package settings.",
      ),
      button("refresh", "Refresh"),
    );
    return out;
  }
  const counts = STATES.map((state) => ({
    state,
    n: listing?.items.filter((d) => d.state === state).length ?? 0,
  })).filter((c) => c.n > 0);
  out.push(
    badgesNode(
      "where",
      [
        { label: LABEL[project.provider], tone: "info" },
        { label: project.name, tone: "neutral" },
        ...(view.cli[project.provider] ? [{ label: "CLI found", tone: "neutral" as const }] : []),
        ...counts.map((c) => ({
          label: `${ICON[c.state]} ${c.n} ${c.state}`,
          tone: TONE[c.state],
        })),
      ],
      drawn,
    ),
  );
  if (view.projects.length > 1)
    out.push(
      choice(
        "project",
        "Project",
        view.projects.map((p) => ({
          id: projectKey(p),
          label: `${LABEL[p.provider]} · ${p.name}`,
        })),
        projectKey(project),
      ),
    );
  if (view.error !== "") out.push(text("error", clip(view.error, 600)));
  if (listing !== undefined) {
    if (listing.items.length === 0) out.push(text("empty", "No deployments."));
    else {
      out.push(
        tableNode(
          "deployments",
          ["State", "Deploy", "Branch", "Commit", "Age", "URL"],
          listing.items.map((d) => [
            `${ICON[d.state]} ${d.state}`,
            d.label,
            d.branch === "" ? d.target : d.branch,
            [d.commit, clip(oneLine(d.message), config.messageChars)].filter(Boolean).join(" "),
            age(d.created, view.now),
            d.url.replace(/^https:\/\//u, ""),
          ]),
          drawn,
        ),
        choice(
          "deployment",
          "Open a deployment for its log and actions",
          listing.items.map((d) => ({
            id: d.id,
            label: `${ICON[d.state]} ${d.label} ${d.branch || d.target}`.trim(),
          })),
          view.selected?.id ?? null,
        ),
      );
    }
    if (listing.truncated)
      out.push(
        text(
          "more",
          "The host cuts an API response at 4 KiB, so some deployments are missing; lower limit in the package settings.",
        ),
      );
  }
  if (view.selected) out.push(detail(view, view.selected));
  out.push(button("refresh", "Refresh"));
  return out;
}
