import type { ActionResult } from "../../actions/registry.ts";
import type { AddressControl } from "../../runtime/address-types.ts";
import type { SubagentsConfig } from "../../config/domains/subagents.ts";
import { createRuntimeAdapter, type RuntimeView } from "../../runtime/adapter.ts";
import type { SubagentSource, SubagentView } from "../../runtime/subagents.ts";
import { createClientStore, type ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import { inboxEntries } from "./hub.ts";

export const AGENT_ACTIONS = {
  open: "agents.open",
  close: "agents.close",
  stop: "agents.stop",
  steer: "subagents.steer",
} as const;

/** A finished agent the person may bring back: one they stopped, or one that failed. */
export const isRevivable = (agent: SubagentView): boolean =>
  agent.state === "stopped" || agent.state === "failed";

export const isActive = (agent: SubagentView): boolean =>
  agent.state === "queued" || agent.state === "running" || agent.state === "stopping";

/** `5s`, `2m05s`, `1h02m`: how long an agent has run, or ran. */
export function formatElapsed(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  return m > 0 ? `${m}m${String(s).padStart(2, "0")}s` : `${s}s`;
}

/** How long `agent` ran: up to now while it is active, else up to when it ended. */
export function elapsedOf(agent: SubagentView, now: number): number | undefined {
  return agent.startedAt === undefined ? undefined : (agent.endedAt ?? now) - agent.startedAt;
}

/** The agents the tray lists: every active one and the finished ones still within `hideFinishedSeconds`. */
export function visibleAgents(
  agents: readonly SubagentView[],
  now: number,
  config: SubagentsConfig,
): readonly SubagentView[] {
  if (!config.enabled) return [];
  const keep = config.hideFinishedSeconds * 1000;
  return agents.filter(
    (agent) =>
      isActive(agent) || keep === 0 || agent.endedAt === undefined || now - agent.endedAt < keep,
  );
}

/** Milliseconds until the next finished agent leaves the hide window, or `undefined` with none due. */
export function nextExpiry(
  agents: readonly SubagentView[],
  now: number,
  config: SubagentsConfig,
): number | undefined {
  if (!config.enabled || config.hideFinishedSeconds === 0) return undefined;
  const keep = config.hideFinishedSeconds * 1000;
  let due: number | undefined;
  for (const agent of agents) {
    if (isActive(agent) || agent.endedAt === undefined) continue;
    const left = agent.endedAt + keep - now;
    if (left > 0 && (due === undefined || left < due)) due = left;
  }
  return due;
}

/** The status segment's text, or `null` (hidden) with nothing to show. */
export function segmentText(
  agents: readonly SubagentView[],
  now: number,
  config: SubagentsConfig,
): string | null {
  const shown = visibleAgents(agents, now, config);
  if (shown.length === 0) return null;
  return fill(config.segmentFormat, {
    label: config.segmentLabel,
    active: shown.filter(isActive).length,
    total: shown.length,
  });
}

/** The agent `ref` names (its run ID or, case-insensitively, its name); with no `ref` the first active one, else the newest. */
export function findAgent(
  agents: readonly SubagentView[],
  ref: string | undefined,
): SubagentView | undefined {
  const wanted = ref?.trim().toLowerCase() ?? "";
  if (wanted === "") return agents.find(isActive) ?? agents.at(-1);
  return (
    agents.find((agent) => agent.id === ref?.trim()) ??
    agents.find((agent) => agent.name.toLowerCase() === wanted)
  );
}

export interface SubagentUi {
  /** The agent whose live view is open. */
  readonly open: string | undefined;
  /** The list of every agent is showing. */
  readonly list: boolean;
  /** The open agent was picked from the list, which closing returns to. */
  readonly back: boolean;
  /** Why the last stop was refused. */
  readonly failure: string | undefined;
  /** Messages in `@agents/inbox` now, and those the person already saw (what was listed when the list last closed). */
  readonly inbox: { readonly entries: readonly string[]; readonly seen: readonly string[] };
}

export interface Subagents {
  readonly ui: Store<SubagentUi>;
  /** Opens the live view of the agent `ref` names. */
  open(ref?: string, fromList?: boolean): ActionResult;
  /** Shows the list of every agent to pick one from. */
  showList(): ActionResult;
  hideList(): void;
  /** Reads `@agents/inbox` again so the list can show what is unread. */
  refreshInbox(): Promise<void>;
  close(): void;
  stop(ref?: string): Promise<ActionResult>;
  /** Resumes the stopped or failed agent `id` from its saved transcript, on its original grants. */
  revive(id: string): Promise<ActionResult>;
  /** The transcript model of the open agent: its own store, so the tool cards draw from it. */
  client(id: string): ClientStore | undefined;
  /** Follows the source so the open view keeps up with its agent; returns the unsubscribe. */
  watch(): () => void;
}

const view = (agent: SubagentView): RuntimeView => ({
  profile: { label: agent.name },
  projection: {
    version: { major: 1, minor: 0 },
    identity: { runtimeId: "agent", historyId: "agent", sessionId: agent.id },
    cursor: "0",
    recent: [],
    submissions: [],
    completedStreams: [],
    waitingApprovals: [],
    runtime: "unknown",
  },
  transcript: agent.transcript,
});

/** Reads what a meta address names; the inbox count comes from it. */
export type ReadAddress = NonNullable<AddressControl["readAddress"]>;

export function createSubagents(source: SubagentSource, readAddress?: ReadAddress): Subagents {
  const ui = createStore<SubagentUi>({
    open: undefined,
    list: false,
    back: false,
    failure: undefined,
    inbox: { entries: [], seen: [] },
  });
  const clients = new Map<string, ClientStore>();
  const feed = (agent: SubagentView): void => {
    let client = clients.get(agent.id);
    if (client === undefined) {
      client = createClientStore({ schedule: () => () => undefined });
      clients.set(agent.id, client);
    }
    createRuntimeAdapter(client, { replaceChanged: true }).ingest(view(agent));
    client.flush();
  };
  const sync = (): void => {
    const id = ui.get().open;
    if (id === undefined) return;
    const agent = source.agents.get().find((candidate) => candidate.id === id);
    if (agent === undefined) subagents.close();
    else feed(agent);
  };
  const subagents: Subagents = {
    ui,
    open(ref, fromList = false) {
      const agent = findAgent(source.agents.get(), ref);
      if (agent === undefined) {
        return {
          ok: false,
          reason: ref === undefined ? "No agents yet." : `No agent matches "${ref}".`,
        };
      }
      feed(agent);
      ui.set((state) => ({
        ...state,
        open: agent.id,
        list: false,
        back: fromList,
        failure: undefined,
      }));
      return { ok: true };
    },
    showList() {
      ui.set((state) => ({ ...state, list: true }));
      void subagents.refreshInbox();
      return { ok: true };
    },
    // Closing the list is reading the inbox: what was counted is seen.
    hideList: () =>
      ui.set((state) => ({
        ...state,
        list: false,
        inbox: { ...state.inbox, seen: state.inbox.entries },
      })),
    async refreshInbox() {
      if (readAddress === undefined) return;
      const read = await readAddress("@agents/inbox").catch(() => undefined);
      if (read?.ok !== true) return;
      const entries = inboxEntries(read.text);
      ui.set((state) => ({ ...state, inbox: { ...state.inbox, entries } }));
    },
    close() {
      const id = ui.get().open;
      if (id !== undefined) clients.delete(id);
      ui.set((state) => ({
        ...state,
        open: undefined,
        list: state.back && source.agents.get().length > 0,
        back: false,
        failure: undefined,
      }));
    },
    async stop(ref) {
      const agent =
        ref === undefined && ui.get().open !== undefined
          ? findAgent(source.agents.get(), ui.get().open)
          : findAgent(source.agents.get().filter(isActive), ref);
      if (agent === undefined || !isActive(agent)) {
        const reason = "No running agent to stop.";
        ui.set((state) => ({ ...state, failure: reason }));
        return { ok: false, reason };
      }
      const result = await source.stop(agent.id);
      ui.set((state) => ({ ...state, failure: result.ok ? undefined : result.reason }));
      return result;
    },
    async revive(id) {
      const agent = source.agents.get().find((candidate) => candidate.id === id);
      if (agent === undefined || !isRevivable(agent)) {
        const reason = "That agent cannot be revived.";
        ui.set((state) => ({ ...state, failure: reason }));
        return { ok: false, reason };
      }
      const result = await source.revive(agent.id);
      ui.set((state) => ({ ...state, failure: result.ok ? undefined : result.reason }));
      return result;
    },
    client: (id) => clients.get(id),
    watch: () => source.agents.subscribe(sync),
  };
  return subagents;
}
