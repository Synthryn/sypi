import type { ChildWorkSnapshot } from "../../../protocol/src/child-work-contract.ts";
import {
  AddressError,
  clipText,
  intQuery,
  lineRange,
  listing,
  type AddressEntry,
} from "./types.ts";
import type { AddressKindSpec } from "./spec.ts";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";

const MAX_INBOX = 32;
const MAX_MESSAGE_BYTES = 4096;
const BRIEF_CHARS = 240;

export interface PeerInfo {
  readonly id: string;
  readonly title: string;
  readonly status: "running" | "idle";
  readonly latest: string;
}

export interface AgentsPort {
  /** The subagents the session started (live and finished). */
  children(sessionId: string): readonly ChildWorkSnapshot[];
  /** The other sessions of this profile this runtime holds open. */
  peers(exceptSessionId: string, profileId: string): readonly PeerInfo[];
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

export function agentsKind(port: AgentsPort, inbox: AgentInbox): AddressKindSpec {
  const own = (sessionId: string, id: string): ChildWorkSnapshot | undefined =>
    port.children(sessionId).find((child) => child.child.execution.runId === id);
  return {
    kind: "agents",
    summary: META_KINDS.agents,
    backing: "live",
    selector: "lines",
    async list(run) {
      const entries: AddressEntry[] = [
        { path: "peers", detail: "other sessions open in this runtime" },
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
        if (peers.length === 0) return "@agents/peers: no other session is open";
        return peers
          .map((peer) =>
            [`${peer.id}  ${peer.status}  ${peer.title}`, clipText(peer.latest, 600)]
              .filter((line) => line !== "")
              .join("\n  "),
          )
          .join("\n\n");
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
      const lines = [
        `agent ${name}`,
        `role: ${child.role.label}`,
        `status: ${child.lifecycle}${child.outcome === null ? "" : `, ${child.outcome}`}`,
        ...(child.served === undefined ? [] : [`model: ${child.served.model ?? "none yet"}`]),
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
        const [name] = address.path;
        if (name === undefined || name === "peers" || name === "inbox")
          throw new AddressError("only one of this session's own subagents can be messaged");
        const child = own(run.sessionId, name);
        if (child === undefined)
          throw new AddressError(`@agents/${name}: not one of this session's subagents`);
        if (child.lifecycle === "terminal") throw new AddressError(`@agents/${name} has finished`);
        const count = inbox.post(name, content);
        return `message ${count} left in the inbox of ${name}`;
      },
    },
  };
}

export interface TranscriptTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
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
    },
  };
}
