import { isApproved, type Host } from "./hosts.ts";
import { SETTING_NAMES, type State } from "./state.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): ("text" | "button" | "input" | "group")[] {
  const kinds = new Set<Node["kind"]>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

/** The tree is limited to 128 nodes; a host takes five at most. */
const MAX_HOSTS_SHOWN = 16;

export function ago(now: number, at: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

function hostGroup(host: Host, state: State, now: number): Node {
  const approved = isApproved(state, host);
  const used = state.usage[host.alias];
  const reach = state.reach[host.alias];
  const facts = [
    host.target,
    host.source === "config" ? "ssh config" : "added here",
    approved ? "Approved" : "Not approved",
    used ? `used ${ago(now, used.at)}` : "never used",
    reach
      ? `${reach.ok ? `reachable, ${reach.ms} ms` : `unreachable: ${reach.note}`} (${ago(now, reach.at)})`
      : "not checked",
  ];
  return {
    kind: "group",
    nodeId: `host:${host.alias}`,
    label: host.alias,
    children: [
      { kind: "text", nodeId: `facts:${host.alias}`, text: facts.join("  ·  ") },
      { kind: "button", nodeId: `check:${host.alias}`, label: `Check ${host.alias}` },
      approved
        ? { kind: "button", nodeId: `revoke:${host.alias}`, label: `Revoke ${host.alias}` }
        : { kind: "button", nodeId: `approve:${host.alias}`, label: `Approve ${host.alias}` },
      ...(host.source === "added"
        ? [
            {
              kind: "button" as const,
              nodeId: `remove:${host.alias}`,
              label: `Remove ${host.alias}`,
            },
          ]
        : []),
    ],
  };
}

export function panelChildren(
  hosts: readonly Host[],
  state: State,
  notice: string,
  now: number,
  filter: string,
): Node[] {
  const shown = hosts.filter((host) => host.alias.includes(filter) || host.target.includes(filter));
  const listed = shown.slice(0, MAX_HOSTS_SHOWN);
  const hidden = shown.length - listed.length;
  return [
    ...(notice === "" ? [] : [{ kind: "text" as const, nodeId: "notice", text: notice }]),
    {
      kind: "group",
      nodeId: "hosts",
      label: `Hosts (${hosts.length})`,
      children:
        listed.length === 0
          ? [
              {
                kind: "text",
                nodeId: "none",
                text:
                  hosts.length === 0
                    ? "No hosts yet. Add one below, or add Host entries to ~/.ssh/config."
                    : `No host matches "${filter}".`,
              },
            ]
          : [
              ...listed.map((host) => hostGroup(host, state, now)),
              ...(hidden > 0
                ? [
                    {
                      kind: "text" as const,
                      nodeId: "more",
                      text: `${hidden} more hosts. Use /ssh <text> to filter.`,
                    },
                  ]
                : []),
            ],
    },
    { kind: "text", nodeId: "add-hint", text: "Add a host as [alias] [user@]host[:port]." },
    {
      kind: "input",
      nodeId: "add",
      label: "Add host",
      value: "",
      maxBytes: 512,
    },
    {
      kind: "group",
      nodeId: "activity",
      label: "Recent commands",
      children:
        state.recent.length === 0
          ? [{ kind: "text", nodeId: "idle", text: "Nothing has run on a remote host yet." }]
          : state.recent.map((entry, index) => ({
              kind: "text" as const,
              nodeId: `recent:${index}`,
              text: [
                entry.alias,
                entry.tool,
                clip(entry.command, 80),
                `${entry.durationMs} ms`,
                entry.exitCode === null ? "no exit code" : `exit ${entry.exitCode}`,
                ago(now, entry.at),
              ].join("  ·  "),
            })),
    },
    {
      kind: "text",
      nodeId: "set-hint",
      text: `Change a setting as <name> <value>: ${SETTING_NAMES.join(", ")}.`,
    },
    {
      kind: "input",
      nodeId: "set",
      label: "Setting",
      value: "",
      maxBytes: 1100,
    },
    {
      kind: "text",
      nodeId: "limits",
      text: `ssh ${state.settings.sshPath}  ·  connect ${state.settings.connectTimeout}s  ·  command timeout ${state.settings.execTimeout}s (max ${state.settings.maxTimeout}s)  ·  output cap ${state.settings.maxOutput} bytes`,
    },
  ];
}
