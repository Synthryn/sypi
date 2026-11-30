import type { Category, Configuration } from "./config.ts";
import type { Installed, Plan } from "./install.ts";
import { badgesNode, button, text, type Node, type Tone } from "./nodes.ts";
import { categoryLabel, type Found } from "./registry.ts";
import { transportOf, type Launch, type Server } from "./server.ts";

export const SEARCH_BYTES = 100;
export type View = "browse" | "installed";

/** What the panel draws; the session builds it from its fields and one search. */
export interface PanelState {
  readonly config: Configuration;
  readonly view: View;
  readonly query: string;
  readonly category: string;
  readonly notice: string;
  readonly found: Found | undefined;
  /** An install waiting for the person's yes. */
  readonly plan: { readonly server: Server; readonly plan: Plan } | undefined;
  readonly installed: readonly Installed[] | undefined;
  readonly badges: boolean;
}

export const IMPORT_HINT =
  "To use a server in SyPi: Profiles → Find other tools (press o) reads this file. Servers arrive turned off, nothing runs until you turn one on, and values for secrets are entered in MCP settings.";

/** The command line or address, as it will be written. */
export const launchText = (launch: Launch): string =>
  launch.kind === "http" ? launch.url : [launch.command, ...launch.args].join(" ");

const needText = (server: Server): string =>
  server.needs
    .map(
      (need) =>
        `${need.name}${need.secret ? " (secret)" : ""}${need.required ? "" : " (optional)"}`,
    )
    .join(", ");

function card(state: PanelState, server: Server, at: number): Node {
  const id = `card:${at}`;
  const tones: { label: string; tone: Tone }[] = [
    { label: server.publisher, tone: "neutral" },
    { label: transportOf(server), tone: "info" },
    { label: categoryLabel(server.category), tone: "neutral" },
    server.verified
      ? { label: "verified", tone: "success" }
      : { label: "unverified", tone: "warning" },
  ];
  if (server.installs !== undefined)
    tones.push({ label: `${server.installs.toLocaleString("en-US")} installs`, tone: "neutral" });
  const children: Node[] = [
    text(`${id}:about`, server.description || "No description."),
    badgesNode(`${id}:badges`, tones, state.badges),
  ];
  if (server.launch) children.push(text(`${id}:runs`, `Adds: ${launchText(server.launch)}`));
  if (server.needs.length > 0) children.push(text(`${id}:needs`, `Needs: ${needText(server)}`));
  if (server.repository !== "") {
    children.push(text(`${id}:repo`, server.repository));
    const open = `client:open:${server.repository}`;
    // A node id is at most 256 bytes; a longer address simply has no button.
    if (server.repository.startsWith("https://") && Buffer.byteLength(open) <= 256)
      children.push(button(open, "Open"));
  }
  if (server.launch) children.push(button(`install:${at}`, "Install"));
  else children.push(text(`${id}:blocked`, server.blocked));
  return { kind: "group", nodeId: id, label: server.title, children };
}

function planCard({ server, plan }: NonNullable<PanelState["plan"]>): Node {
  const env = server.needs.filter((need) => need.kind === "env");
  const lines = [
    `File: ${plan.loaded.label}${plan.loaded.digest === null ? " (new)" : ""}`,
    `${plan.replaces ? "Replaces" : "Adds"} “${plan.key}”:`,
    JSON.stringify({ [plan.key]: plan.entry }, null, 2),
    env.length > 0
      ? `Variables: ${env.map((need) => need.name).join(", ")}, with no value written.`
      : "",
    "Nothing is run. The host shows the file change and asks before it is written.",
  ].filter((line) => line !== "");
  return {
    kind: "group",
    nodeId: "plan",
    label: `Install ${server.title}?`,
    children: [
      text("plan:text", lines.join("\n")),
      button("confirm", "Write to file"),
      button("cancel", "Cancel"),
    ],
  };
}

function browse(state: PanelState): Node[] {
  const nodes: Node[] = [];
  const { found } = state;
  if (found) {
    nodes.push(
      text(
        "count",
        found.servers.length === 0
          ? "No server matches. Try another word or category."
          : `${found.servers.length} of ${found.total} shown.`,
      ),
    );
    found.servers.forEach((server, at) => nodes.push(card(state, server, at)));
    // After the cards: on a phone a long registry notice would push every result off the screen.
    found.notices.slice(0, 4).forEach((notice, at) => nodes.push(text(`notice:${at}`, notice)));
  }
  return nodes;
}

function managed(state: PanelState): Node[] {
  const rows = state.installed ?? [];
  if (rows.length === 0)
    return [
      text("none", `Nothing installed through this panel in ${state.config.configPath} yet.`),
    ];
  return rows.map(
    (row, at): Node => ({
      kind: "group",
      nodeId: `row:${at}`,
      label: `${row.key}${row.enabled ? "" : " (off)"}`,
      children: [
        text(`row:${at}:runs`, row.summary),
        button(`${row.enabled ? "off" : "on"}:${row.key}`, row.enabled ? "Turn off" : "Turn on"),
        button(`rm:${row.key}`, "Remove"),
      ],
    }),
  );
}

/** The /mcp-market panel: the view switch, the search, a pending install and the cards or installed rows. */
export function panelChildren(state: PanelState): Node[] {
  const nodes: Node[] = [];
  if (state.notice !== "") nodes.push(text("notice", state.notice));
  nodes.push({
    kind: "choice",
    nodeId: "view",
    label: "Show",
    options: [
      { id: "browse", label: "Browse" },
      { id: "installed", label: "Installed" },
    ],
    selectedId: state.view,
  });
  if (state.plan) nodes.push(planCard(state.plan));
  if (state.view === "browse") {
    nodes.push(
      {
        kind: "input",
        nodeId: "search",
        label: "Search servers",
        value: state.query,
        maxBytes: SEARCH_BYTES,
      },
      // One button that steps through the categories: a choice lists every one on its own row, and nine rows push the servers off the screen.
      button(
        "category",
        `Category: ${state.category === "" ? "All" : categoryLabel(state.category as Category)}`,
        "tag",
      ),
      ...browse(state),
    );
  } else nodes.push(...managed(state), text("hint", IMPORT_HINT));
  return nodes;
}
