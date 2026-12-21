import type { ActionHandler } from "../../actions/defaults.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";

/**
 * What the stop surface says. `stopping` lasts until the runtime reports the run ended; it turns
 * into `stopped` only when that report is a cancellation, and into `idle` when the run finished
 * or failed on its own first.
 */
export type RunPhase = "idle" | "running" | "stopping" | "stopFailed" | "stopped";

/** Client-side memory of what was asked, keyed by the run it was asked about. */
export interface RunUi {
  readonly stopRequestedFor: string | undefined;
  readonly stopFailure: { readonly runId: string; readonly reason: string } | undefined;
  readonly continueOfferedFor: string | undefined;
  /** The run whose first Esc is waiting for its second (`runtime.confirmInterrupt`). */
  readonly confirmStopFor: string | undefined;
}

export interface RunView {
  readonly phase: RunPhase;
  readonly runId: string | undefined;
  readonly reason: string | undefined;
  readonly continueOffered: boolean;
  /** The first of two stop presses was made. */
  readonly confirming: boolean;
}

/** How long the first of two stop presses waits for the second. */
const CONFIRM_MS = 3000;

/** How long an interrupting send waits for the stopped run to end before it is queued instead. */
const STOP_WAIT_MS = 5000;

const IDLE: RunView = {
  phase: "idle",
  runId: undefined,
  reason: undefined,
  continueOffered: false,
  confirming: false,
};

/** The latest run of the active session, and what the user did to it. */
export function selectRunView(state: ClientState, ui: RunUi): RunView {
  const sessionId = state.activeSessionId;
  const runId =
    sessionId === undefined ? undefined : state.entities.sessions[sessionId]?.runIds.at(-1);
  const run = runId === undefined ? undefined : state.entities.runs[runId];
  if (runId === undefined || run === undefined) return IDLE;
  if (run.status === "running") {
    const failure = ui.stopFailure?.runId === runId ? ui.stopFailure.reason : undefined;
    const phase =
      ui.stopRequestedFor === runId ? "stopping" : failure === undefined ? "running" : "stopFailed";
    return {
      phase,
      runId,
      reason: failure,
      continueOffered: false,
      confirming: ui.confirmStopFor === runId,
    };
  }
  if (run.status === "cancelled") {
    return {
      phase: "stopped",
      runId,
      reason: undefined,
      continueOffered: ui.continueOfferedFor === runId,
      confirming: false,
    };
  }
  return { ...IDLE, runId };
}

export interface RunControl {
  readonly ui: Store<RunUi>;
  view(): RunView;
  /** `session.send` and `run.stop`: the actions the composer, the keymap and the palette run. */
  readonly handlers: Readonly<Record<"session.send" | "run.stop", ActionHandler>>;
}

export function createRunControl(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
  readonly config: Store<SypiConfig>;
}): RunControl {
  const { client, control, config } = deps;
  const ui = createStore<RunUi>({
    stopRequestedFor: undefined,
    stopFailure: undefined,
    continueOfferedFor: undefined,
    confirmStopFor: undefined,
  });
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;
  const view = (): RunView => selectRunView(client.get(), ui.get());
  let sending = false;

  async function send(text: string, sessionId: string): Promise<ReturnType<ActionHandler>> {
    if (sending) return { ok: false, reason: "the previous message is still being sent" };
    sending = true;
    const sentDraft = client.get().ui[sessionId]?.draft ?? "";
    try {
      const result = await control.send(text);
      if (!result.ok) return result;
      // Text typed while the send was in flight is the next message, not the one just sent.
      if ((client.get().ui[sessionId]?.draft ?? "") === sentDraft) client.setDraft(sessionId, "");
      ui.set((current) => ({ ...current, continueOfferedFor: undefined }));
      return { ok: true };
    } finally {
      sending = false;
    }
  }

  /** Resolves once the run is no longer running; gives up after `STOP_WAIT_MS` and lets the send queue. */
  const runEnded = (): Promise<void> => {
    const live = (): boolean => {
      const phase = view().phase;
      return phase === "running" || phase === "stopping" || phase === "stopFailed";
    };
    if (!live()) return Promise.resolve();
    let off: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<void>((resolve) => {
      off = client.subscribe(() => {
        if (!live()) resolve();
      });
    });
    const patience = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_WAIT_MS);
    });
    return Promise.race([ended, patience]).finally(() => {
      clearTimeout(timer);
      off?.();
    });
  };

  /** `confirm`: the user's own stop key, which asks twice when `runtime.confirmInterrupt` is on. */
  const stop = async (
    confirm = false,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> => {
    const current = view();
    switch (current.phase) {
      case "running":
      case "stopFailed": {
        const runId = current.runId as string;
        if (confirm && config.get().runtime.confirmInterrupt && !current.confirming) {
          ui.set((state) => ({ ...state, confirmStopFor: runId }));
          clearTimeout(confirmTimer);
          confirmTimer = setTimeout(
            () => ui.set((state) => ({ ...state, confirmStopFor: undefined })),
            CONFIRM_MS,
          );
          return { ok: true };
        }
        clearTimeout(confirmTimer);
        ui.set((state) => ({
          ...state,
          stopRequestedFor: runId,
          stopFailure: undefined,
          confirmStopFor: undefined,
        }));
        const result = await control.stop();
        if (!result.ok) {
          ui.set((state) => ({
            ...state,
            stopRequestedFor: undefined,
            stopFailure: { runId, reason: result.reason },
          }));
        }
        return result;
      }
      case "stopping":
        return { ok: false, reason: "already stopping" };
      case "stopped":
        ui.set((state) => ({ ...state, continueOfferedFor: current.runId }));
        return { ok: true };
      case "idle":
        return { ok: false, reason: "nothing is running" };
    }
  };

  return {
    ui,
    view,
    handlers: {
      // The composer passes the text it shows expanded (pasted chips included); other callers send the draft.
      async "session.send"(text?: string) {
        const sessionId = client.get().activeSessionId;
        if (sessionId === undefined) return { ok: false, reason: "no session is open" };
        const typed = text ?? client.get().ui[sessionId]?.draft ?? "";
        // A continue word alone resumes a stopped run; the same word in a running or idle session is a message.
        const word = typed.trim().toLowerCase();
        const resume =
          view().phase === "stopped" &&
          config
            .get()
            .runtime.continueWords.split(",")
            .some((w) => w.trim().toLowerCase() === word && word !== "");
        const draft = resume ? config.get().runtime.continueText : typed;
        if (draft.trim() !== "") {
          // Steer: the running turn reads the message at its next step; nothing stops or queues.
          if (
            config.get().queue.sendMode === "steer" &&
            view().phase === "running" &&
            control.steer !== undefined
          ) {
            const steered = await control.steer(draft);
            if (steered.ok) client.setDraft(sessionId, "");
            return steered;
          }
          // Interrupt: the answer in progress stops first, then this message goes as the next turn.
          if (config.get().queue.sendMode === "interrupt" && view().phase === "running") {
            const stopped = await stop();
            if (!stopped.ok) return stopped;
            await runEnded();
          }
          return send(draft, sessionId);
        }
        const current = view();
        if (current.phase !== "stopped") return { ok: false, reason: "nothing to send" };
        // Enter on an empty composer after a stop first offers to continue, then continues.
        if (!current.continueOffered) {
          ui.set((state) => ({ ...state, continueOfferedFor: current.runId }));
          return { ok: true };
        }
        return send(config.get().runtime.continueText, sessionId);
      },
      "run.stop": () => stop(true),
    },
  };
}
