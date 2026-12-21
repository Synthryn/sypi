import type { SubagentHubConfig } from "../../config/domains/subagent-hub.ts";
import type { SubagentView } from "../../runtime/subagents.ts";
import { fill } from "../../text/template.ts";

export interface HubRow {
  readonly agent: SubagentView;
  /** How many agents sit above it in the tree; 0 when flat. */
  readonly depth: number;
}

// The helper's own words about its task (`intent`) are searched too, not just its name and state.
const matches = (agent: SubagentView, query: string): boolean =>
  `${agent.name} ${agent.state} ${agent.model} ${agent.intent ?? ""}`.toLowerCase().includes(query);

/**
 * The agents as the list shows them: each helper right under the agent that started it (a flat
 * list keeps the readback's order), and under a filter only the matches plus the agents above them.
 */
export function hubRows(
  agents: readonly SubagentView[],
  query: string,
  tree: boolean,
): readonly HubRow[] {
  const wanted = query.trim().toLowerCase();
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const keep = new Set<string>();
  for (const agent of agents) {
    if (wanted !== "" && !matches(agent, wanted)) continue;
    keep.add(agent.id);
    if (!tree) continue;
    for (
      let up = byId.get(agent.parentId ?? "");
      up !== undefined && !keep.has(up.id);
      up = byId.get(up.parentId ?? "")
    )
      keep.add(up.id);
  }
  const shown = agents.filter((agent) => keep.has(agent.id));
  if (!tree) return shown.map((agent) => ({ agent, depth: 0 }));
  const children = new Map<string, SubagentView[]>();
  const top: SubagentView[] = [];
  for (const agent of shown) {
    const parent = agent.parentId !== undefined && keep.has(agent.parentId) ? agent.parentId : "";
    if (parent === "" || parent === agent.id) top.push(agent);
    else children.set(parent, [...(children.get(parent) ?? []), agent]);
  }
  const rows: HubRow[] = [];
  const seen = new Set<string>();
  const walk = (agent: SubagentView, depth: number): void => {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    rows.push({ agent, depth });
    for (const child of children.get(agent.id) ?? []) walk(child, depth + 1);
  };
  for (const agent of top) walk(agent, 0);
  return rows;
}

/**
 * The messages an `@agents/inbox` read lists, one string each. The read numbers them by position,
 * which shifts when the runtime drops its oldest, so the number is left out.
 */
export function inboxEntries(text: string): readonly string[] {
  return text
    .split(/^\[\d+\] from /gmu)
    .slice(1)
    .map((entry) => entry.trim());
}

/** Messages in `entries` the person has not seen: a multiset difference, so it keeps rising once the inbox is full. */
export function unreadCount(entries: readonly string[], seen: readonly string[]): number {
  const left = new Map<string, number>();
  for (const entry of seen) left.set(entry, (left.get(entry) ?? 0) + 1);
  let unread = 0;
  for (const entry of entries) {
    const had = left.get(entry) ?? 0;
    if (had > 0) left.set(entry, had - 1);
    else unread++;
  }
  return unread;
}

/** What the main agent is asked when the person steers `agent`: the person's words stay in their own block. */
export function steerPrompt(
  config: SubagentHubConfig,
  agent: SubagentView,
  message: string,
): string {
  return fill(config.steerRequest, { name: agent.name, id: agent.id, message: message.trim() });
}
