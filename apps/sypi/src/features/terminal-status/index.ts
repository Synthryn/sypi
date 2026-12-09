import type { SypiConfig } from "../../config/schema.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import {
  forMultiplexer,
  PROGRESS_ACTIVE,
  PROGRESS_CLEAR,
  STATUS_CLEAR,
  statusRecord,
  ttyWriter,
  type RunState,
} from "./osc.ts";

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
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Mirrors the run onto the terminal while the settings ask: the busy indicator (OSC 9;4, kept
 * alive while a turn runs) and the OSC 7501 program status. Both are off by default; turning one
 * off clears what it left behind.
 */
export function watchTerminalStatus(deps: TerminalStatusDeps): () => void {
  const send = (sequence: string) => deps.write(forMultiplexer(sequence, deps.env));
  let busy = false;
  let beat: ReturnType<typeof setInterval> | undefined;
  let reported: string | undefined;

  const setBusy = (next: boolean) => {
    if (next === busy) return;
    busy = next;
    clearInterval(beat);
    beat = undefined;
    send(next ? PROGRESS_ACTIVE : PROGRESS_CLEAR);
    if (next) {
      beat = setInterval(() => send(PROGRESS_ACTIVE), HEARTBEAT_MS);
      beat.unref();
    }
  };
  const apply = () => {
    const { busyIndicator, programStatus } = deps.config.get().environment;
    const run = runState(deps.client.get());
    setBusy(busyIndicator && (run.state === "working" || run.state === "blocked"));
    const next = programStatus ? statusRecord(run.state, run.kind) : undefined;
    if (next === reported) return;
    if (next === undefined) send(STATUS_CLEAR);
    else send(next);
    reported = next;
  };
  apply();
  const stops = [deps.client.subscribe(apply), deps.config.subscribe(apply)];
  return () => {
    for (const stop of stops) stop();
    setBusy(false);
    if (reported !== undefined) send(STATUS_CLEAR);
  };
}

export const terminalStatusFeature: Feature = {
  id: "terminal-status",
  install: ({ client, config }) => watchTerminalStatus({ client, config, write: ttyWriter() }),
};
