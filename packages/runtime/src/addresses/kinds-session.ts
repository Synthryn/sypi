import type {
  ChildProgress,
  ChildWorkSnapshot,
} from "../../../protocol/src/child-work-contract.ts";
import {
  AddressError,
  clipText,
  intQuery,
  lineRange,
  listing,
  type AddressEntry,
} from "./types.ts";
import type { AddressKindSpec } from "./spec.ts";
import { META_KINDS, type MetaAddress } from "../../../protocol/src/meta-address.ts";

const MAX_INBOX = 32;
const MAX_MESSAGE_BYTES = 4096;
const BRIEF_CHARS = 240;

export interface PeerInfo {
  readonly id: string;
  readonly title: string;
  readonly status: "running" | "idle";
  readonly latest: string;
}

/** Another SyPi window attached to this runtime. */
export interface PeerClient {
  readonly id: string;
  readonly sessionId: string;
  readonly status: "running" | "idle";
  /** Milliseconds since the epoch of the window's last request. */
  readonly lastActiveMs: number;
}

/** A subagent as `@agents/<id>` shows it: its snapshot plus what the runtime knows live. */
export type ChildAgent = ChildWorkSnapshot & {
  readonly progress?: ChildProgress;
  /** The model it runs on, by name, when the runtime can name it. */
  readonly model?: string;
  /** A model or effort the user's agent asked for, which the child's next attempt uses. */
  readonly next?: { readonly model: string; readonly effort: string | null };
};

export interface AgentsPort {
  /** The subagents the session started (live and finished). */
  children(sessionId: string): readonly ChildAgent[];
  /** The other sessions of this profile this runtime holds open. */
  peers(exceptSessionId: string, profileId: string): readonly PeerInfo[];
  /** The other windows of this profile attached to this runtime; never another profile's. */
  clients(exceptClientId: string, profileId: string): readonly PeerClient[];
  /**
   * Moves an unfinished child to another model the profile allows, or to another effort of the
   * same model, for its next attempt. Throws an `AddressError` naming why it cannot.
   */
  retarget(childRunId: string, change: { model?: string; effort?: string }): string;
}

/** Messages a parent left for its subagents, read by the subagent itself at `@agents/inbox`. */
export class AgentInbox {
  readonly #boxes = new Map<string, string[]>();
  post(childRunId: string, text: string): number {
    const box = this.#boxes.get(childRunId) ?? [];
    if (box.length >= MAX_INBOX) throw new AddressError(`the inbox holds ${MAX_INBOX} messages`);
    box.push(text);
    this.#boxes.set(childRunId, box);
    return box.length;
  }
  read(childRunId: string): readonly string[] {
    return this.#boxes.get(childRunId) ?? [];
  }
}

const ago = (ms: number): string => {
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return seconds < 90 ? `${seconds}s` : `${Math.round(seconds / 60)}m`;
};

function describeProgress(progress: ChildProgress): string[] {
  return [
    `elapsed: ${ago(progress.startedAtMs)}`,
    ...(progress.intent === undefined || progress.intent === ""
      ? []
      : [`doing: ${clipText(progress.intent, 240)}`]),
    ...(progress.tool === undefined ? [] : [`tool: ${progress.tool}`]),
    `tokens: ${progress.inputTokens} in, ${progress.outputTokens} out`,
  ];
}

export function agentsKind(port: AgentsPort, inbox: AgentInbox): AddressKindSpec {
  const own = (sessionId: string, id: string): ChildAgent | undefined =>
    port.children(sessionId).find((child) => child.child.execution.runId === id);
  return {
    kind: "agents",
    summary: META_KINDS.agents,
    backing: "live",
    selector: "lines",
    async list(run) {
      const entries: AddressEntry[] = [
        { path: "peers", detail: "other sessions and windows open in this runtime" },
        { path: "inbox", detail: "messages from the agent that started this one" },
      ];
      for (const child of port.children(run.sessionId))
        entries.push({
          path: child.child.execution.runId,
          detail: `${child.role.label}: ${child.lifecycle}${child.outcome === null ? "" : ` (${child.outcome})`}`,
        });
      return entries;
    },
    async read(run, address) {
      const [name] = address.path;
      if (name === undefined) return listing("agents", await this.list(run));
      if (name === "peers") {
        const peers = port.peers(run.sessionId, run.profileId);
        const windows = port.clients(run.scope.clientId, run.profileId);
        if (peers.length === 0 && windows.length === 0)
          return "@agents/peers: no other session or window is open";
        const sessions = peers.map((peer) =>
          [`${peer.id}  ${peer.status}  ${peer.title}`, clipText(peer.latest, 600)]
            .filter((line) => line !== "")
            .join("\n  "),
        );
        const clients = windows.map(
          (client) =>
            `window ${client.id}  ${client.status}  session ${client.sessionId}  active ${ago(client.lastActiveMs)} ago`,
        );
        return [...sessions, ...clients].join("\n\n");
      }
      if (name === "inbox") {
        if (run.parentRunId === undefined)
          return "@agents/inbox: this run was not started by an agent";
        const messages = inbox.read(run.runId);
        return messages.length === 0
          ? "@agents/inbox: no messages"
          : messages.map((text, index) => `[${index + 1}] ${text}`).join("\n\n");
      }
      const child = own(run.sessionId, name);
      if (child === undefined)
        throw new AddressError(`@agents/${name}: not one of this session's subagents`);
      const model = child.served?.model ?? child.model;
      const lines = [
        `agent ${name}`,
        `role: ${child.role.label}`,
        `status: ${child.lifecycle}${child.outcome === null ? "" : `, ${child.outcome}`}`,
        ...(model === undefined || model === null ? [] : [`model: ${model}`]),
        ...(child.next === undefined
          ? []
          : [
              `next attempt: ${child.next.model}${child.next.effort === null ? "" : `, effort ${child.next.effort}`}`,
            ]),
        ...(child.progress === undefined ? [] : describeProgress(child.progress)),
        ...(inbox.read(name).length === 0 ? [] : [`messages sent: ${inbox.read(name).length}`]),
        "",
        child.result === null ? "(no result yet)" : child.result.text,
      ];
      return lineRange(lines.join("\n"), address.range);
    },
    write: {
      performer: "handler",
      scope: "coordination",
      tier: "write",
      maxBytes: MAX_MESSAGE_BYTES,
      async handler(run, address, content) {
        const [name, setting, ...extra] = address.path;
        if (name === undefined || name === "peers" || name === "inbox" || extra.length > 0)
          throw new AddressError("only one of this session's own subagents can be written");
        const child = own(run.sessionId, name);
        if (child === undefined)
          throw new AddressError(`@agents/${name}: not one of this session's subagents`);
        if (child.lifecycle === "terminal") throw new AddressError(`@agents/${name} has finished`);
        if (setting === undefined)
          return `message ${inbox.post(name, content)} left in the inbox of ${name}`;
        if (setting !== "model" && setting !== "effort")
          throw new AddressError(`@agents/${name}/${setting}: write model or effort`);
        const value = content.trim();
        if (value === "" || value.length > 256 || /[\r\n]/u.test(value))
          throw new AddressError(`@agents/${name}/${setting}: write one ${setting} name`);
        if (child.lifecycle !== "queued" && child.lifecycle !== "running")
          throw new AddressError(`@agents/${name} is stopping`);
        return port.retarget(name, { [setting]: value });
      },
    },
  };
}

export interface TranscriptTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** The turns an address selects (`turns`, `detail`, `budget`) as text; over budget keeps the newest end. */
export function renderTranscript(
  address: MetaAddress,
  messages: readonly TranscriptTurn[],
): string {
  const turns: TranscriptTurn[][] = [];
  for (const message of messages) {
    if (message.role === "user" || turns.length === 0) turns.push([message]);
    else turns.at(-1)?.push(message);
  }
  const wanted = intQuery(address, "turns", -10, -10_000, 10_000);
  const picked = wanted < 0 ? turns.slice(wanted) : turns.slice(0, wanted || undefined);
  const brief = address.query["detail"] === "brief";
  const text = picked
    .flat()
    .map((m) => {
      const body =
        brief && m.text.length > BRIEF_CHARS ? `${m.text.slice(0, BRIEF_CHARS)}…` : m.text;
      return `[${m.role}]\n${body}`;
    })
    .join("\n\n");
  const budget = intQuery(address, "budget", 16 * 1024, 256, 64 * 1024);
  // Over budget keeps the newest end: the part a reader asks for after "what just happened".
  const bytes = Buffer.from(text);
  const fitted =
    bytes.length <= budget
      ? text
      : `[older text cut to fit budget=${budget}]\n${bytes
          .subarray(bytes.length - budget)
          .toString("utf8")
          .replace(/^\uFFFD+/u, "")}`;
  return lineRange(fitted, address.range);
}

export interface SessionsPort {
  /** Sessions of one profile only: another profile's sessions are never visible to a run. */
  list(profileId: string): readonly {
    readonly id: string;
    readonly title: string;
    readonly status: string;
  }[];
  /** The saved messages in order, oldest first; undefined when no such session in that profile. */
  transcript(id: string, profileId: string): Promise<readonly TranscriptTurn[] | undefined>;
}

export function sessionKind(port: SessionsPort): AddressKindSpec {
  return {
    kind: "session",
    summary: META_KINDS.session,
    backing: "generated",
    selector: "opaque",
    async list(run) {
      return port
        .list(run.profileId)
        .map((s) => ({ path: s.id, detail: `${s.status}  ${s.title}` }));
    },
    async read(run, address) {
      const [id] = address.path;
      if (id === undefined) return listing("session", await this.list(run));
      const messages = await port.transcript(id, run.profileId);
      if (messages === undefined) throw new AddressError(`@session/${id}: no such session`);
      return renderTranscript(address, messages);
    },
  };
}
