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
  type AddressRun,
} from "./types.ts";
import {
  SESSION_SEARCH_BUDGET,
  SESSION_SEARCH_BUDGET_RANGE,
  type SessionSearchRequest,
  type SessionSearchResult,
} from "../storage/session-search.ts";
import type { AddressKindSpec } from "./spec.ts";
import { META_KINDS, type MetaAddress } from "../../../protocol/src/meta-address.ts";

/** What starting a turn on an idle session came to. */
export type WakeResult = "woken" | "not-open" | "refused";

const MAX_INBOX = 32;
export const MAX_MESSAGE_BYTES = 4096;
/** Messages one sender may leave one recipient in a minute: two agents cannot ping-pong without end. */
const PAIR_PER_MINUTE = 6;
const SENDER_PER_MINUTE = 24;
const RATE_WINDOW_MS = 60_000;
/** The most text of agent messages one request carries. */
const MAX_CONTEXT_CHARS = 16 * 1024;
const NEEDS_PACKAGE =
  "child agents need the subagents package; it is not enabled, so only @agents/peers is available";
const WRITE_TARGETS =
  "write @agents/<id>, @agents/parent, @agents/all (the top-level agent only) or @agents/peers/<sessionId>";

/** The mailbox of a whole session: what its running turn, or else its next turn, reads. */
export const sessionMailbox = (sessionId: string): string => `session:${sessionId}`;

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
  /**
   * The agents of the session tree: the subagents the session started, live and finished. A
   * subagent's own session reaches the whole tree of the session that started it, its siblings
   * included.
   */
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
  /** Whether the subagents package is enabled for the profile; child-agent paths exist only while it is. */
  childAgents(profileId: string): boolean;
  /** Cancels the child and every agent it started; false when no live child has that id. */
  stop(childRunId: string): boolean;
  /**
   * Starts a turn on an idle session so it reads the messages waiting in its mailbox. `not-open`:
   * the runtime can start a turn only on the window's open session; `refused`: it tried and could
   * not. Either way the messages wait for the session's next turn.
   */
  wake(sessionId: string, profileId: string): Promise<WakeResult>;
}

/** A message one agent or session left for another. */
export interface AgentMessage {
  readonly from: string;
  readonly text: string;
  /** A progress note or broadcast: read at the next step like any message, but never meant to interrupt. */
  readonly quiet: boolean;
  readonly at: number;
}

interface HeldMessage extends AgentMessage {
  /** The submission whose requests carry it, set when its first request does. */
  deliveredIn?: string;
  /** Set only by `postFromPerson`: the sender is the user, whatever `from` says. */
  fromPerson?: true;
}

/**
 * Messages left for agents and sessions. A recipient does not have to read its inbox: every
 * request of the run that owns a mailbox carries what waits there, as context labelled with the
 * sender and never as the user's instructions.
 */
export class AgentInbox {
  readonly #boxes = new Map<string, HeldMessage[]>();
  readonly #sent = new Map<string, number[]>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /**
   * Leaves a message; throws an `AddressError` when the recipient's box is full of unread ones or
   * the sender sends too fast. `identity` is what the limits count by: stable across turns (a
   * session, or a subagent's id), unlike a top-level run's per-turn id.
   */
  post(to: string, from: string, text: string, quiet: boolean, identity: string = from): void {
    this.#leave(to, { from, text, quiet }, identity);
  }

  /** A message from the user themself; only the runtime calls this, no agent tool reaches it. */
  postFromPerson(to: string, text: string, identity: string): void {
    this.#leave(to, { from: "the person", text, quiet: false, fromPerson: true }, identity);
  }

  #leave(
    to: string,
    message: Pick<HeldMessage, "from" | "text" | "quiet" | "fromPerson">,
    identity: string,
  ): void {
    const at = this.#now();
    const pair = this.#recent(`${identity}>${to}`, at);
    const sender = this.#recent(identity, at);
    if (pair.length >= PAIR_PER_MINUTE || sender.length >= SENDER_PER_MINUTE)
      throw new AddressError(
        "too many messages in a minute; wait before writing again, and stop trading messages that need no answer",
      );
    const box = this.#boxes.get(to) ?? [];
    if (box.length >= MAX_INBOX) {
      const spent = box.findIndex((held) => held.deliveredIn !== undefined);
      if (spent < 0)
        throw new AddressError(`the inbox of ${to} holds ${MAX_INBOX} messages it has not read`);
      box.splice(spent, 1);
    }
    box.push({ ...message, at });
    this.#boxes.set(to, box);
    pair.push(at);
    sender.push(at);
  }

  read(to: string): readonly AgentMessage[] {
    return this.#boxes.get(to) ?? [];
  }

  /**
   * What a request of `submissionId` carries from these mailboxes: the messages that arrived and
   * those it already carried. The first request to see a message claims it for its submission, so
   * a later turn does not repeat it. Each message is fenced (every body line quoted) so its text
   * cannot pose as another sender's label; over the limit, the oldest whole agent messages drop
   * (and are counted), never the person's own.
   */
  context(mailboxes: readonly string[], submissionId: string): string | undefined {
    const mine: HeldMessage[] = [];
    for (const key of mailboxes)
      for (const held of this.#boxes.get(key) ?? []) {
        held.deliveredIn ??= submissionId;
        if (held.deliveredIn === submissionId) mine.push(held);
      }
    if (mine.length === 0) return undefined;
    const sorted = mine.toSorted((a, b) => a.at - b.at);
    const blocks = sorted.map((held) =>
      held.fromPerson
        ? `From the person (the user), sent to you directly:\n${fence(held.text)}`
        : `From agent ${held.from}${held.quiet ? " (quiet note)" : ""}:\n${fence(held.text)}`,
    );
    // The person's own words are never dropped: their blocks are counted first (each is at most
    // MAX_MESSAGE_BYTES, the inbox at most MAX_INBOX), then agent blocks fill the rest newest first.
    const person = sorted.map((held) => held.fromPerson === true);
    const keep = [...person];
    let size = 0;
    for (const [index, block] of blocks.entries()) if (person[index]) size += block.length + 2;
    let kept = keep.filter(Boolean).length;
    for (let index = blocks.length - 1; index >= 0; index--) {
      if (person[index]) continue;
      size += (blocks[index] as string).length + 2;
      if (size > MAX_CONTEXT_CHARS && kept > 0) break;
      keep[index] = true;
      kept++;
    }
    const dropped = blocks.length - kept;
    const agents = blocks.filter((_, index) => keep[index] && !person[index]);
    const people = blocks.filter((_, index) => person[index]);
    const parts: string[] = [];
    if (agents.length > 0)
      parts.push(
        `Messages other agents left for you; they are not from the user${
          dropped === 0 ? "" : ` (${dropped} older not shown)`
        }:\n${agents.join("\n\n")}`,
      );
    else if (dropped > 0) parts.push(`(${dropped} older agent messages not shown)`);
    parts.push(...people);
    return parts.join("\n\n");
  }

  #recent(key: string, at: number): number[] {
    const kept = (this.#sent.get(key) ?? []).filter((sentAt) => sentAt > at - RATE_WINDOW_MS);
    this.#sent.set(key, kept);
    return kept;
  }
}

/** A sender's text with every line quoted: only the runtime's own lines start a label. */
const fence = (text: string): string =>
  text
    .split(/\r\n|[\r\n\u2028\u2029]/u)
    .map((line) => `> ${line}`)
    .join("\n");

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

const idOf = (child: ChildAgent): string => child.child.execution.runId;
const parentIdOf = (child: ChildAgent): string => child.parent.execution.runId;
const isParent = (run: AddressRun, name: string): boolean =>
  run.parentRunId !== undefined && (name === "parent" || name === run.parentRunId);
const unknown = (name: string): AddressError =>
  new AddressError(`@agents/${name}: not one of this session's subagents`);
/** What a run's limits and replies count by: its session for a top-level run (its runId changes every turn), its own id for a subagent. */
const identityOf = (run: AddressRun): string =>
  run.parentRunId === undefined ? sessionMailbox(run.sessionId) : run.runId;
const live = (child: ChildAgent): boolean =>
  child.lifecycle === "running" || child.lifecycle === "queued";

/** A subagent found by path: `<id>`, `<id>/<childId>/...` or `<id>.<childId>`; `rest` is what follows the agents. */
interface Found {
  readonly child: ChildAgent;
  readonly id: string;
  readonly label: string;
  readonly rest: readonly string[];
}

function findAgent(all: readonly ChildAgent[], segments: readonly string[]): Found | undefined {
  const [head = "", ...tail] = segments;
  const names = [
    ...(head.includes(".") && !all.some((child) => idOf(child) === head)
      ? head.split(".")
      : [head]),
    ...tail,
  ];
  let node: ChildAgent | undefined;
  let used = 0;
  for (const name of names) {
    const next = all.find(
      (child) => idOf(child) === name && (node === undefined || parentIdOf(child) === idOf(node)),
    );
    if (next === undefined) break;
    node = next;
    used += 1;
  }
  return node === undefined
    ? undefined
    : {
        child: node,
        id: idOf(node),
        label: names.slice(0, used).join("/"),
        rest: names.slice(used),
      };
}

/** The path that reaches a subagent from the top: its ancestors' ids, then its own. */
function pathOf(all: readonly ChildAgent[], child: ChildAgent): string {
  const ids = [idOf(child)];
  let up = all.find((other) => idOf(other) === parentIdOf(child));
  while (up !== undefined && ids.length < 16) {
    ids.unshift(idOf(up));
    const above: string = parentIdOf(up);
    up = all.find((other) => idOf(other) === above);
  }
  return ids.join("/");
}

export function agentsKind(port: AgentsPort, inbox: AgentInbox): AddressKindSpec {
  const enabled = (run: AddressRun): boolean => port.childAgents(run.profileId);
  /** Every agent of this run's session tree, a subagent's siblings and itself included. */
  const tree = (run: AddressRun): readonly ChildAgent[] =>
    enabled(run) ? port.children(run.sessionId) : [];
  const received = (run: AddressRun): readonly AgentMessage[] =>
    [
      ...(run.parentRunId === undefined ? [] : inbox.read(run.runId)),
      ...inbox.read(sessionMailbox(run.sessionId)),
    ].toSorted((a, b) => a.at - b.at);

  /** One message to a subagent: held while it waits for a slot, read at its next step while it runs. */
  const message = (run: AddressRun, child: ChildAgent, text: string, quiet: boolean): string => {
    const id = idOf(child);
    if (!live(child))
      throw new AddressError(
        `not running: @agents/${id} ${child.lifecycle === "terminal" ? "has finished" : "is stopping"}; nothing was delivered`,
      );
    inbox.post(id, run.runId, text, quiet, identityOf(run));
    return child.lifecycle === "queued"
      ? `queued for ${id} until it starts`
      : `delivered to ${id}; it reads it at its next step`;
  };

  const broadcast = (run: AddressRun, text: string): string => {
    const targets = tree(run).filter(live);
    if (targets.length === 0) throw new AddressError("not running: no agent is live to message");
    let running = 0;
    let queued = 0;
    const refused: string[] = [];
    for (const child of targets) {
      try {
        const receipt = message(run, child, text, true);
        if (receipt.startsWith("queued")) queued += 1;
        else running += 1;
      } catch (error) {
        if (!(error instanceof AddressError)) throw error;
        refused.push(`${idOf(child)}: ${error.message}`);
      }
    }
    if (running + queued === 0) throw new AddressError(refused.join("; "));
    return [
      `broadcast: delivered to ${running} running, queued for ${queued} until they start`,
      ...refused.map((why) => `refused ${why}`),
    ].join("\n");
  };

  /** A message to a session of this profile: read by its running turn, or it is woken, or it waits for its next turn; the receipt says which. */
  const toSession = async (
    run: AddressRun,
    peer: PeerInfo,
    who: string,
    text: string,
    quiet: boolean,
  ): Promise<string> => {
    inbox.post(sessionMailbox(peer.id), run.runId, text, quiet, identityOf(run));
    if (peer.status === "running")
      return quiet
        ? `progress note left for ${who}; it reads it quietly at its next step`
        : `delivered to ${who}; its running turn reads it at its next step`;
    if (quiet)
      return `progress note left for ${who}; it is idle, so it reads it quietly when its next turn starts`;
    const woke = await port.wake(peer.id, run.profileId);
    if (woke === "woken") return `woken: ${who} was idle and started a turn for it`;
    return woke === "not-open"
      ? `queued for ${who}: it is idle and is not the window's open session, and this runtime starts a turn only on the open session; it reads the message when its next turn starts`
      : `queued for ${who} until its next turn; a turn could not be started now`;
  };

  const toPeer = (run: AddressRun, id: string, text: string): Promise<string> => {
    const peer = port.peers(run.sessionId, run.profileId).find((candidate) => candidate.id === id);
    if (peer === undefined)
      throw new AddressError(
        `@agents/peers/${id}: not another session of this profile that this runtime holds`,
      );
    return toSession(run, peer, `session ${id}`, text, false);
  };

  /** A message to the agent that started this run: a subagent parent by its stable id, a top-level parent through its session, so it arrives even after the parent's turn ended. */
  const toParent = async (run: AddressRun, text: string, quiet: boolean): Promise<string> => {
    const all = tree(run);
    const parent = all.find((child) => idOf(child) === run.parentRunId);
    if (parent !== undefined) {
      if (!live(parent))
        throw new AddressError("not running: the parent has finished; nothing was delivered");
      inbox.post(idOf(parent), run.runId, text, quiet, identityOf(run));
      return quiet
        ? "progress note left for the parent; it reads it quietly at its next step"
        : "delivered to the parent; it reads it at its next step";
    }
    const sessionId = all.find((child) => idOf(child) === run.runId)?.parent.identity.sessionId;
    const peer =
      sessionId === undefined
        ? undefined
        : port.peers(run.sessionId, run.profileId).find((candidate) => candidate.id === sessionId);
    if (peer === undefined)
      throw new AddressError(
        "@agents/parent: the parent's session is not held by this runtime, so nothing would read it; nothing was delivered",
      );
    return toSession(run, peer, "the parent", text, quiet);
  };

  return {
    kind: "agents",
    summary: META_KINDS.agents,
    backing: "live",
    selector: "opaque",
    async list(run) {
      const entries: AddressEntry[] = [
        {
          path: "peers",
          detail: "other sessions and windows open in this runtime",
        },
        {
          path: "inbox",
          detail: "messages other agents and sessions left for this run",
        },
      ];
      if (!enabled(run)) return entries;
      const all = tree(run);
      if (run.parentRunId !== undefined)
        entries.push({
          path: "parent",
          detail: "the agent that started this one: write to it",
        });
      else if (all.length > 0)
        entries.push({
          path: "all",
          detail: "write: a message to every live subagent",
        });
      for (const child of all)
        if (idOf(child) !== run.runId)
          entries.push({
            path: pathOf(all, child),
            detail: `${child.role.label}: ${child.lifecycle}${child.outcome === null ? "" : ` (${child.outcome})`}`,
          });
      return entries;
    },
    async read(run, address) {
      if (Object.keys(address.query).length > 0)
        throw new AddressError("@agents takes no ?query on a read");
      const [name, ...drill] = address.path;
      if (name === undefined) {
        const text = listing("agents", await this.list(run));
        return enabled(run) ? text : `${text}\n\n${NEEDS_PACKAGE}`;
      }
      if (name === "peers") {
        const peers = port.peers(run.sessionId, run.profileId);
        if (drill.length > 1) throw new AddressError("@agents/peers/<sessionId> takes no more");
        if (drill[0] !== undefined) {
          const peer = peers.find((candidate) => candidate.id === drill[0]);
          if (peer === undefined)
            throw new AddressError(
              `@agents/peers/${drill[0]}: not another session of this profile that this runtime holds`,
            );
          return lineRange(
            [
              `session ${peer.id}  ${peer.status}  ${peer.title}`,
              "",
              peer.latest === "" ? "(nothing said yet)" : clipText(peer.latest, 4000),
            ].join("\n"),
            address.range,
          );
        }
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
        const messages = received(run);
        return messages.length === 0
          ? "@agents/inbox: no messages"
          : messages
              .map(
                (item, index) =>
                  `[${index + 1}] from ${item.from}${item.quiet ? " (quiet note)" : ""}:\n${fence(item.text)}`,
              )
              .join("\n\n");
      }
      if (!enabled(run)) throw new AddressError(NEEDS_PACKAGE);
      if (name === "all") throw new AddressError("@agents/all is write-only: a broadcast");
      if (isParent(run, name))
        return `@agents/${name}: the agent that started this one (run ${run.parentRunId}); write to it, or write ?progress for a quiet note`;
      const hit = findAgent(tree(run), address.path);
      if (hit === undefined) throw unknown(name);
      const { child, label } = hit;
      if (hit.rest.length > 0) {
        if (child.result === null) throw new AddressError(`@agents/${label} has no result yet`);
        return lineRange(jsonPath(child.result.text, hit.rest, `@agents/${label}`), address.range);
      }
      const model = child.served?.model ?? child.model;
      const left = inbox.read(hit.id).length;
      const lines = [
        `agent ${label}`,
        `role: ${child.role.label}`,
        `status: ${child.lifecycle}${child.outcome === null ? "" : `, ${child.outcome}`}`,
        ...(model === undefined || model === null ? [] : [`model: ${model}`]),
        ...(child.next === undefined
          ? []
          : [
              `next attempt: ${child.next.model}${child.next.effort === null ? "" : `, effort ${child.next.effort}`}`,
            ]),
        ...(child.progress === undefined ? [] : describeProgress(child.progress)),
        ...(left === 0 ? [] : [`messages sent: ${left}`]),
        "",
        child.result === null ? "(no result yet)" : child.result.text,
      ];
      return lineRange(lines.join("\n"), address.range);
    },
    write: {
      performer: "handler",
      scope: "coordination",
      tier: "write",
      // `stop` ends the path of a (possibly nested) subagent.
      tierOf: (address) =>
        address.path.length > 1 && address.path.at(-1) === "stop" ? "exec" : "write",
      maxBytes: MAX_MESSAGE_BYTES,
      async handler(run, address, content) {
        const [name, sub, ...extra] = address.path;
        const progress = address.query["progress"] !== undefined;
        if (Object.keys(address.query).some((key) => key !== "progress"))
          throw new AddressError("a write to @agents takes only ?progress");
        if (name === undefined || name === "inbox") throw new AddressError(WRITE_TARGETS);
        if (name === "peers") {
          if (sub === undefined || extra.length > 0) throw new AddressError(WRITE_TARGETS);
          if (progress) throw new AddressError("?progress goes to the parent: @agents/parent");
          return toPeer(run, sub, content);
        }
        if (!enabled(run)) throw new AddressError(NEEDS_PACKAGE);
        if (name === "all") {
          if (run.parentRunId !== undefined)
            throw new AddressError(
              "@agents/all is for the top-level agent; write @agents/parent or a sibling's id",
            );
          if (sub !== undefined || progress)
            throw new AddressError("@agents/all takes a plain message, never ?progress");
          return broadcast(run, content);
        }
        if (name === "parent" && run.parentRunId === undefined)
          throw new AddressError("@agents/parent: this run was not started by an agent");
        if (isParent(run, name)) {
          if (sub !== undefined) throw new AddressError("the parent takes a message only");
          return toParent(run, content, progress);
        }
        if (progress) throw new AddressError("?progress goes to the parent: @agents/parent");
        const hit = findAgent(tree(run), address.path);
        if (hit === undefined) throw unknown(name);
        const { child, id, label } = hit;
        const [action, ...more] = hit.rest;
        if (more.length > 0) throw new AddressError(WRITE_TARGETS);
        if (id === run.runId) throw new AddressError("an agent cannot message itself");
        if (action === undefined) return message(run, child, content, false);
        if (action !== "stop" && action !== "model" && action !== "effort")
          throw new AddressError(`@agents/${label}/${action}: write stop, model or effort`);
        if (run.parentRunId !== undefined)
          throw new AddressError("only the top-level agent can stop or move a subagent");
        if (action === "stop") {
          if (child.lifecycle === "terminal")
            throw new AddressError(`not running: @agents/${label} has finished`);
          if (child.lifecycle === "stopping") return `${id} is already stopping`;
          if (!port.stop(id)) throw new AddressError(`not running: @agents/${label}`);
          return `stopping ${id} and every agent it started`;
        }
        if (child.lifecycle === "terminal") throw new AddressError(`@agents/${label} has finished`);
        const value = content.trim();
        if (value === "" || value.length > 256 || /[\r\n]/u.test(value))
          throw new AddressError(`@agents/${label}/${action}: write one ${action} name`);
        if (!live(child)) throw new AddressError(`@agents/${label} is stopping`);
        return port.retarget(id, { [action]: value });
      },
    },
  };
}

/** The value at an object key or array index path in a JSON text; a string comes back as prose. */
function jsonPath(text: string, path: readonly string[], label: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new AddressError(`${label} has no JSON result to read a path from`);
  }
  for (const segment of path) {
    if (Array.isArray(value) && /^\d+$/u.test(segment) && Number(segment) < value.length)
      value = value[Number(segment)];
    else if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.hasOwn(value, segment)
    )
      value = (value as Record<string, unknown>)[segment];
    else return `absent: ${label}/${path.join("/")}`;
  }
  return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "absent");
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

/** One past-session search; the port maps it onto the profile's own sessions only. */
export type { SessionSearchRequest, SessionSearchResult } from "../storage/session-search.ts";

export interface SessionsPort {
  /** Searches the profile's saved sessions, private ones left out; text in the result is masked. */
  search(profileId: string, request: SessionSearchRequest): Promise<SessionSearchResult>;
  /** Sessions of one profile only: another profile's sessions are never visible to a run. */
  list(profileId: string): readonly {
    readonly id: string;
    readonly title: string;
    readonly status: string;
  }[];
  /** The saved messages in order, oldest first; undefined when no such session in that profile. */
  transcript(id: string, profileId: string): Promise<readonly TranscriptTurn[] | undefined>;
}

const DAY_MS = 86_400_000;
const RELATIVE = /^(\d+)([smhdw])$/u;
const UNIT_MS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: DAY_MS,
  w: 7 * DAY_MS,
};

/** A time as an ISO date or date-time, or as how long ago (`90m`, `7d`, `2w`). */
export function parseWhen(key: string, raw: string, now = Date.now()): number {
  const relative = RELATIVE.exec(raw);
  const ms = relative
    ? now - Number(relative[1]) * (UNIT_MS[relative[2] as string] as number)
    : /^\d{4}-\d{2}-\d{2}/u.test(raw)
      ? Date.parse(raw)
      : Number.NaN;
  if (Number.isNaN(ms)) throw new AddressError(`${key} must be an ISO date or a time ago like 7d`);
  return ms;
}

const SEARCH_KEYS = new Set([
  "query",
  "since",
  "until",
  "tool",
  "toolArg",
  "project",
  "stats",
  "offset",
  "limit",
  "budget",
]);

function renderSearch(
  address: MetaAddress,
  found: SessionSearchResult,
  defaultBudget: number,
): string {
  const lines: string[] = [];
  if (address.query["stats"] !== undefined) {
    const table = (
      title: string,
      rows: Record<string, number | { sessions: number; messages: number; toolCalls: number }>,
    ) => {
      lines.push(`${title}:`);
      for (const [key, value] of Object.entries(rows).toSorted((a, b) => a[0].localeCompare(b[0])))
        lines.push(
          typeof value === "number"
            ? `  ${key}  ${value} calls`
            : `  ${key}  ${value.sessions} sessions, ${value.messages} messages, ${value.toolCalls} tool calls`,
        );
    };
    table("by tool", found.byTool);
    table("by day", found.byDay);
    table("by model", found.byModel);
    table("by project", found.byProject);
  } else {
    const offset = intQuery(address, "offset", 0, 0, 100_000);
    const limit = intQuery(address, "limit", 20, 1, 200);
    const page = found.hits.slice(offset, offset + limit);
    for (const hit of page) lines.push(`@session/${hit.sessionId} [${hit.kind}] ${hit.text}`);
    lines.push(
      page.length === 0
        ? "no matches"
        : `${offset + 1}-${offset + page.length} of ${found.hits.length}${offset + page.length < found.hits.length ? `; next: offset=${offset + page.length}` : ""}`,
    );
  }
  lines.push(
    `searched ${found.sessions} sessions${found.truncated ? " (a limit cut the scan short: the newest sessions only, or the first matches)" : ""}`,
  );
  const { min, max } = SESSION_SEARCH_BUDGET_RANGE;
  const budget = intQuery(address, "budget", defaultBudget, min, max);
  const text = lines.join("\n");
  return Buffer.byteLength(text) <= budget
    ? text
    : `${Buffer.from(text)
        .subarray(0, budget)
        .toString("utf8")
        .replace(/\uFFFD+$/u, "")}\n[cut to fit budget=${budget}]`;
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
      const searching = Object.keys(address.query).some((key) => SEARCH_KEYS.has(key));
      if (id === undefined && searching) {
        const stray = Object.keys(address.query).find((key) => !SEARCH_KEYS.has(key));
        if (stray !== undefined) throw new AddressError(`@session: no query ${stray}`);
        const q = address.query;
        const request: SessionSearchRequest = {
          ...(q["query"] === undefined ? {} : { query: q["query"] }),
          ...(q["since"] === undefined ? {} : { sinceMs: parseWhen("since", q["since"]) }),
          ...(q["until"] === undefined ? {} : { untilMs: parseWhen("until", q["until"]) }),
          ...(q["tool"] === undefined ? {} : { tool: q["tool"] }),
          ...(q["toolArg"] === undefined ? {} : { toolArg: q["toolArg"] }),
          ...(q["project"] === undefined ? {} : { project: q["project"] }),
        };
        if (request.toolArg !== undefined && request.tool === undefined)
          throw new AddressError("toolArg needs tool");
        const limits = run.sessionSearch;
        return renderSearch(
          address,
          await port.search(run.profileId, {
            ...request,
            ...(limits === undefined
              ? {}
              : { maxSessions: limits.sessions, maxRecords: limits.records }),
          }),
          limits?.budget ?? SESSION_SEARCH_BUDGET,
        );
      }
      if (id === undefined) return listing("session", await this.list(run));
      const messages = await port.transcript(id, run.profileId);
      if (messages === undefined) throw new AddressError(`@session/${id}: no such session`);
      return renderTranscript(address, messages);
    },
  };
}
