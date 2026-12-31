import { isApproved, sandboxNote, type Host } from "./hosts.ts";
import type { ResolvedHost } from "./ssh.ts";
import { SETTING_NAMES, type Settings, type State } from "./state.ts";
import { clip } from "@synthryn/sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; approves?: true }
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

function ago(now: number, at: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

function hostGroup(host: Host, state: State, now: number): Node {
  const approved = isApproved(state, host);
  const used = state.usage[host.alias];
  const reach = state.reach[host.alias];
  const facts = [
    host.target,
    ...(host.proxy === undefined ? [] : [host.proxy]),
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
        : { kind: "button", nodeId: `review:${host.alias}`, label: `Approve ${host.alias}` },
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

/** A view of its own for one approval: all it covers, then the button that allows exactly that. */
export const approvalChildren = (host: ResolvedHost, notice: string): Node[] => [
  { kind: "text", nodeId: "notice", text: notice },
  {
    kind: "text",
    nodeId: "resolves",
    text: [
      `Once approved, SyPi may run commands on ${host.alias} (${host.source === "config" ? "ssh config" : "added here"}) and read and write its files. What ssh would use:`,
      ...host.resolves,
    ].join("\n"),
  },
  {
    kind: "button",
    nodeId: `approve:${host.alias}:${host.approval}`,
    label: `Approve ${host.alias}`,
    approves: true,
  },
  { kind: "button", nodeId: "back", label: "Back" },
];

const agentStatus = (value: string): Node => ({
  kind: "text",
  nodeId: "agent-status",
  text: value,
});

/** The one place the user lets ssh see their SSH agent; off until they press the button. */
function agentNodes(settings: Settings, offered: boolean): Node[] {
  if (settings.agentSocket !== "")
    return [
      agentStatus(
        "ssh uses the agent socket you set (agentSocket). Clear it to use your own agent.",
      ),
    ];
  if (!offered)
    return [
      agentStatus(
        "SyPi started without an SSH agent (SSH_AUTH_SOCK unset), so keys held only in an agent fail. Set agentSocket to a socket path to use one.",
      ),
    ];
  return settings.useAgent
    ? [
        agentStatus("ssh may use your SSH agent, so keys held only in the agent work."),
        { kind: "button", nodeId: "agent:off", label: "Stop using my SSH agent" },
      ]
    : [
        agentStatus(
          "Off: ssh cannot see your SSH agent, so keys held only in it fail with Permission denied (publickey). Allow it to let ssh sign with your agent's keys.",
        ),
        { kind: "button", nodeId: "agent:on", label: "Use my SSH agent" },
      ];
}

export function panelChildren(
  hosts: readonly Host[],
  state: State,
  notice: string,
  now: number,
  filter: string,
  agentOffered: boolean,
  homeKnown: boolean,
): Node[] {
  const shown = hosts.filter((host) => host.alias.includes(filter) || host.target.includes(filter));
  const listed = shown.slice(0, MAX_HOSTS_SHOWN);
  const hidden = shown.length - listed.length;
  return [
    ...(notice === "" ? [] : [{ kind: "text" as const, nodeId: "notice", text: notice }]),
    {
      kind: "group",
      nodeId: "hosts",
      label:
        filter === "" ? `Hosts (${hosts.length})` : `Hosts (${shown.length} of ${hosts.length})`,
      children:
        listed.length === 0
          ? [
              {
                kind: "text",
                nodeId: "none",
                text:
                  hosts.length === 0
                    ? `${
                        homeKnown || state.settings.configPath !== ""
                          ? "No hosts yet. Add one below, or add Host entries to ~/.ssh/config."
                          : "No hosts yet. SyPi gave this package no home folder, so ~/.ssh/config is not read: set configPath to a config file, or add a host below."
                      }${sandboxNote()}`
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
      kind: "group",
      nodeId: "agent",
      label: "SSH agent",
      children: agentNodes(state.settings, agentOffered),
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
