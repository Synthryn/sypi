import { createElement } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import type { SessionUsage } from "../../runtime/control.ts";
import type { SubagentView } from "../../runtime/subagents.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { userMessageCount } from "../quit/resume-hint.ts";
import {
  childClear,
  forMultiplexer,
  liveWriter,
  PROGRESS_ACTIVE,
  PROGRESS_CLEAR,
  PROGRESS_PAUSED,
  STATUS_CLEAR,
  resumeClear,
  resumeRecord,
  statusRecord,
  supportsProgress,
  supportsStatusProtocol,
  ttyWriter,
  type RunState,
} from "./osc.ts";
import { resumeToken } from "./resume-token.ts";
import { SupportBridge, type AskStatusSupport } from "./support-bridge.tsx";
import { partingStderr, partingStdout } from "../../terminal-write.ts";

/** Terminals such as Ghostty drop a busy indicator that is not refreshed within about 15 seconds. */
const HEARTBEAT_MS = 10_000;

/** The active session's state: waiting on the person, running, or how its latest run ended. */
export function runState(state: ClientState): {
  state: RunState;
  kind?: "permission" | "question";
} {
  const id = state.activeSessionId;
  if (id === undefined) return { state: "idle" };
  const { approvals, asks, runs, sessions } = state.entities;
  if (Object.values(approvals).some((a) => a.sessionId === id && a.status === "pending"))
    return { state: "blocked", kind: "permission" };
  if (Object.values(asks).some((a) => a.sessionId === id && a.status === "pending"))
    return { state: "blocked", kind: "question" };
  const last = sessions[id]?.runIds.at(-1);
  const status = last === undefined ? undefined : runs[last]?.status;
  if (status === "running") return { state: "working" };
  if (status === "failed") return { state: "error" };
  return { state: status === "done" ? "done" : "idle" };
}

export interface TerminalStatusDeps {
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly write: (text: string) => void;
  /** Writes what is sent on the way out, when the app can no longer queue it; `write` by default. */
  readonly quitWrite?: (text: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  /** The host's resume token; by default the one taken out of the environment at start. */
  readonly token?: string | undefined;
  /** Asks the terminal whether it reads OSC 7501, once an app is running that can. */
  readonly support?: Store<{ readonly ask: AskStatusSupport | undefined }>;
  /** The model in use, when the runtime reports one. */
  readonly model?: () => string | undefined;
  /** The session's child agents; each live one gets a record of its own. */
  readonly children?: Store<readonly SubagentView[]>;
  /** Token totals of the open session, read when its state changes. */
  readonly usage?: () => (() => Promise<SessionUsage | undefined>) | undefined;
  readonly cwd?: string;
  /** The flags that lead back to the runtime in use, for the command that resumes the session. */
  readonly runtimeFlags?: readonly string[];
  /** Whether the session is private, and so not kept to resume. */
  readonly private?: () => boolean;
}

const LIVE_CHILD = new Set<SubagentView["state"]>(["queued", "running", "stopping"]);

/** What the run is doing or waiting on, in a few words for the record's `msg`. */
function runMessage(state: ClientState, run: { state: RunState }): string | undefined {
  const id = state.activeSessionId;
  if (id === undefined) return undefined;
  const { approvals, asks, activity, sessions, messages, toolCalls } = state.entities;
  if (run.state === "blocked") {
    const ask = Object.values(asks).find((a) => a.sessionId === id && a.status === "pending");
    if (ask !== undefined) return ask.question;
    return Object.values(approvals).find((a) => a.sessionId === id && a.status === "pending")
      ?.prompt;
  }
  if (run.state !== "working") return undefined;
  const intent = activity[id]?.intent;
  if (intent) return intent;
  for (const messageId of (sessions[id]?.messageIds ?? []).toReversed()) {
    const call = (messages[messageId]?.toolCallIds ?? [])
      .map((callId) => toolCalls[callId])
      .findLast((c) => c?.status === "running");
    if (call !== undefined) return call.name;
  }
  return undefined;
}

/**
 * Mirrors the run onto the terminal while the settings ask: the busy indicator (OSC 9;4, kept
 * alive while a turn runs, paused while it waits on the person, off by default), the OSC 7501 program status (on by default in a
 * terminal that is known to read it or says so when asked; with the message, model, tokens and one record per live child agent)
 * and, when the host gave an `OSC7577_TOKEN`, the signed OSC 7577 resume record of the open session.
 * Turning one off clears what it left behind; the resume record is left for a crash and cleared
 * only by {@link clearResumeRecord} on a deliberate quit.
 */
export function watchTerminalStatus(deps: TerminalStatusDeps): () => void {
  const env = deps.env ?? process.env;
  const token = deps.token ?? resumeToken();
  // tmux reads progress and status itself and passes them on; only the resume record needs wrapping.
  let send = deps.write;
  const sendWrapped = (sequence: string) => deps.write(forMultiplexer(sequence, env));
  let progress: string | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  let reported: string | undefined;
  let children = new Map<string, string>();
  let resumed: string | undefined;
  let tokens: number | undefined;
  let tokensFor: string | undefined;
  let stopped = false;
  let answered = false;
  let askedFor: string | undefined;

  const setProgress = (next: string | undefined) => {
    if (next === progress) return;
    progress = next;
    clearInterval(beat);
    beat = undefined;
    send(next ?? PROGRESS_CLEAR);
    if (next !== undefined) {
      beat = setInterval(() => send(next), HEARTBEAT_MS);
      beat.unref();
    }
  };
  const readTokens = (key: string) => {
    tokensFor = key;
    const read = deps.usage?.();
    if (read === undefined) return;
    void read()
      .then((totals) => {
        if (stopped || tokensFor !== key) return undefined;
        const next =
          totals === undefined ? undefined : (totals.input.value ?? 0) + (totals.output.value ?? 0);
        if (next === tokens) return undefined;
        tokens = next;
        return apply();
      })
      .catch(() => undefined);
  };
  /** Asked again when the run's state changes: a slow terminal's late answer counts from then on. */
  const askSupport = (key: string) => {
    const ask = deps.support?.get().ask;
    if (ask === undefined || askedFor === key) return;
    askedFor = key;
    void ask()
      .then((yes) => {
        if (stopped || answered || !yes) return undefined;
        answered = true;
        return apply();
      })
      .catch(() => undefined);
  };
  const sendResume = () => {
    if (token === undefined) return;
    const state = deps.client.get();
    const id = state.activeSessionId;
    const keep =
      id !== undefined &&
      id !== CONNECTING_SESSION &&
      userMessageCount(state.entities, id) > 0 &&
      deps.private?.() !== true;
    const next = keep ? id : undefined;
    if (next === resumed) return;
    resumed = next;
    if (next !== undefined)
      sendWrapped(resumeRecord(token, next, deps.cwd ?? process.cwd(), deps.runtimeFlags));
    else sendWrapped(resumeClear(token));
  };
  const apply = () => {
    const { busyIndicator, programStatus } = deps.config.get().environment;
    const state = deps.client.get();
    const run = runState(state);
    const bar = {
      working: PROGRESS_ACTIVE,
      blocked: PROGRESS_PAUSED,
      idle: undefined,
      done: undefined,
      error: undefined,
    };
    setProgress(busyIndicator && supportsProgress(env) ? bar[run.state] : undefined);
    sendResume();
    const key = `${state.activeSessionId}:${run.state}`;
    const reads = answered || supportsStatusProtocol(env, token);
    if (programStatus === "auto" && !reads) askSupport(key);
    const on = programStatus === "on" || (programStatus === "auto" && reads);
    if (on && tokensFor !== key) readTokens(key);
    const next = on
      ? statusRecord({
          state: run.state,
          kind: run.kind,
          msg: runMessage(state, run),
          model: deps.model?.(),
          tokens,
        })
      : undefined;
    if (next !== reported) {
      send(next ?? STATUS_CLEAR);
      reported = next;
    }
    const live = new Map<string, string>();
    for (const child of on ? (deps.children?.get() ?? []) : []) {
      if (!LIVE_CHILD.has(child.state)) continue;
      live.set(
        child.id,
        statusRecord({
          state: child.state === "queued" ? "idle" : "working",
          id: child.id,
          title: child.name,
          msg: child.intent,
          model: child.model,
          tokens:
            child.usage === undefined
              ? undefined
              : child.usage.inputTokens + child.usage.outputTokens,
        }),
      );
    }
    for (const [id, record] of live) if (children.get(id) !== record) send(record);
    for (const id of children.keys()) if (!live.has(id)) send(childClear(id));
    children = live;
  };
  apply();
  const stops = [deps.client.subscribe(apply), deps.config.subscribe(apply)];
  if (deps.support !== undefined) stops.push(deps.support.subscribe(apply));
  if (deps.children !== undefined) stops.push(deps.children.subscribe(apply));
  return () => {
    stopped = true;
    for (const stop of stops) stop();
    send = deps.quitWrite ?? deps.write;
    setProgress(undefined);
    for (const id of children.keys()) send(childClear(id));
    if (reported !== undefined) send(STATUS_CLEAR);
  };
}

/** Drops the host's resume record: called on a deliberate quit only, never after a crash. */
export function clearResumeRecord(
  write: (text: string) => void = ttyWriter(),
  env: NodeJS.ProcessEnv = process.env,
  token: string | undefined = resumeToken(),
): void {
  if (token !== undefined) write(forMultiplexer(resumeClear(token), env));
}

/** The last words of a deliberate quit: the host's resume record is dropped, then the hints are printed. */
export function finishQuit(printed: string | undefined, kept: string | undefined): void {
  clearResumeRecord();
  if (printed !== undefined) partingStdout(printed);
  if (kept !== undefined) partingStderr(`${kept}\n`);
}

export function createTerminalStatusFeature(
  deps: Pick<TerminalStatusDeps, "children" | "usage" | "runtimeFlags"> = {},
): Feature {
  return {
    id: "terminal-status",
    install: ({ client, config, app, slots }) => {
      const support = createStore<{ readonly ask: AskStatusSupport | undefined }>({
        ask: undefined,
      });
      const stop = watchTerminalStatus({
        client,
        config,
        write: liveWriter(),
        quitWrite: ttyWriter(),
        support,
        model: () => app.get().runtime?.model,
        private: () => config.get().privacy.private,
        ...deps,
      });
      const onSupport = (ask: AskStatusSupport | undefined) => support.set({ ask });
      const bridge = slots.register({
        slot: "stop",
        owner: "terminal-status",
        op: { kind: "add", placement: "before" },
        render: () => createElement(SupportBridge, { onSupport }),
      });
      return () => {
        if (bridge.ok) bridge.registration.dispose();
        stop();
      };
    },
  };
}

export const terminalStatusFeature: Feature = createTerminalStatusFeature();
