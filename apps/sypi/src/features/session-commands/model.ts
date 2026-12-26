import { randomUUID } from "node:crypto";
import type { ActionResult, ActionSpec } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeControl, SideUsage } from "../../runtime/control.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { createIdleCompaction, reachedThreshold } from "./idle-compact.ts";
import { resolveDirectory } from "./directory.ts";
import { markCompaction } from "./marker.ts";
import { createClear, type ClearUi } from "./clear.ts";
import { sideAnswer, sideContext } from "./side-result.ts";

/** The side thread's panel: one question at a time, never part of the conversation. */
export interface SideUi {
  readonly id: string;
  readonly question: string;
  readonly phase: "asking" | "answered" | "failed" | "cancelled";
  readonly text: string;
  /** The provider's receipt for this question, when it reported one. */
  readonly usage?: SideUsage;
}

/** What the person is told about a compaction, in the runtime's own order of states. */
type CompactUi =
  | { readonly phase: "idle" }
  | { readonly phase: "queued" }
  | { readonly phase: "autoQueued"; readonly percent: number }
  | { readonly phase: "running" }
  | { readonly phase: "awaiting" }
  | { readonly phase: "failed"; readonly reason: string };

type MoveUi =
  | { readonly phase: "idle" }
  | { readonly phase: "confirm"; readonly from: string; readonly to: string }
  | { readonly phase: "moving"; readonly from: string; readonly to: string }
  | { readonly phase: "failed"; readonly reason: string };

interface SessionUi {
  readonly clear: ClearUi;
  readonly side: SideUi | undefined;
  readonly compact: CompactUi;
  readonly move: MoveUi;
  /** Whether a turn is running now, for what only makes sense then (steering with a side answer). */
  readonly running: boolean;
}

export const SESSION_ACTIONS = {
  cd: "workspace.cd",
  cdConfirm: "workspace.cd.confirm",
  cdCancel: "workspace.cd.cancel",
  compact: "session.compact",
  clear: "session.clear",
  clearConfirm: "session.clear.confirm",
  clearCancel: "session.clear.cancel",
  compactCancel: "session.compact.cancel",
  compactAllow: "session.compact.allow",
  compactDecline: "session.compact.decline",
  side: "session.side",
  sideStop: "session.side.stop",
  sideDismiss: "session.side.dismiss",
  sideSteer: "session.side.steer",
} as const;

export type SessionActionId = (typeof SESSION_ACTIONS)[keyof typeof SESSION_ACTIONS];

export interface SessionCommands {
  readonly ui: Store<SessionUi>;
  readonly handlers: Readonly<Record<SessionActionId, ActionSpec["run"]>>;
  /** Start following the runtime's context readback; returns the stop function. */
  watch(): () => void;
}

const unsupported = (what: string) => ({
  ok: false as const,
  reason: `this runtime cannot ${what}`,
});

/** The share of the window in use as a whole percent, or `undefined` when the model's limit is unknown. */
const percentOf = (ratio: number | null): number | undefined =>
  ratio === null ? undefined : Math.round(ratio * 100);

export function createSessionCommands(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
}): SessionCommands {
  const { client, control, app, config } = deps;
  const ui = createStore<SessionUi>({
    side: undefined,
    compact: { phase: "idle" },
    move: { phase: "idle" },
    clear: { phase: "idle" },
    running: false,
  });
  const patch = (change: Partial<SessionUi>): void => ui.set((state) => ({ ...state, ...change }));

  /** The compaction results already reported, so the runtime's repeated readbacks add one marker. */
  const reported = new Set<string>();
  /** The request whose context use already staged an automatic compaction. */
  let autoStagedFor: string | undefined;
  let sequence = 0;

  const runningNow = (): boolean => {
    const state = client.get();
    const session = state.activeSessionId;
    const runId =
      session === undefined ? undefined : state.entities.sessions[session]?.runIds.at(-1);
    return runId !== undefined && state.entities.runs[runId]?.status === "running";
  };

  /** Stages the usual compaction for a conversation left idle above the threshold. */
  async function stageIdle(stillIdle: () => boolean): Promise<void> {
    if (ui.get().compact.phase !== "idle") return;
    const view = await control.context?.();
    const percent = view === undefined ? undefined : percentOf(view.ratio);
    if (view?.phase !== "ready" || autoStagedFor === view.requestId) return;
    // The run may have started while the readback was awaited.
    if (!reachedThreshold(view, config.get().session.continuity.idleCompactTokens) || !stillIdle())
      return;
    autoStagedFor = view.requestId;
    const { idleCompactMethod } = config.get().session.continuity;
    const staged = await control.compact?.(
      idleCompactMethod === "shake" ? { method: "shake" } : {},
    );
    // With the window unknown there is no share to show, only a token count reached.
    if (staged?.ok === true)
      patch({
        compact: percent === undefined ? { phase: "queued" } : { phase: "autoQueued", percent },
      });
  }
  const idle = createIdleCompaction({
    client,
    config,
    running: runningNow,
    stage: stageIdle,
  });

  async function refresh(): Promise<void> {
    const view = await control.context?.();
    if (view === undefined) return;
    idle.arm();
    const percent = percentOf(view.ratio);
    // A ratio without a stated source is the runtime's own working-out, so it counts as estimated.
    const certainty =
      percent === undefined ? "unavailable" : (view.input?.certainty ?? "estimated");
    const shown = certainty === "unavailable" ? null : (percent ?? null);
    app.set((state) =>
      state.context?.percent === shown && state.context.certainty === certainty
        ? state
        : { ...state, context: { percent: shown, certainty } },
    );
    const asked = view.phase === "awaiting-consent" ? client.get().activeSessionId : undefined;
    app.set((state) =>
      state.compactionAsked === asked ? state : { ...state, compactionAsked: asked },
    );
    const key = `${view.requestId}:${view.phase}`;
    switch (view.phase) {
      case "awaiting-consent":
        patch({ compact: { phase: "awaiting" } });
        break;
      case "preparing":
        patch({ compact: { phase: "running" } });
        break;
      case "committed":
        if (!reported.has(key)) {
          reported.add(key);
          markCompaction(client, config.get().session, view);
        }
        patch({ compact: { phase: "idle" } });
        break;
      case "failed":
      case "blocked":
      case "cancelled":
        if (!reported.has(key)) {
          reported.add(key);
          patch({ compact: { phase: "failed", reason: view.reason } });
        }
        break;
      case "declined":
        patch({ compact: { phase: "idle" } });
        break;
      case "ready":
        break;
    }
  }

  const refreshQuietly = (): void => {
    // A failed read leaves the last known state; the next change notice reads again.
    void refresh().catch(() => undefined);
  };

  function watch(): () => void {
    const stopNotices = control.onContextChanged?.(refreshQuietly);
    // A finished run leaves the readback of its last request: read it then too.
    let lastRun: string | undefined;
    // Typing is activity: a draft being written is not an idle conversation.
    let lastDraft = "";
    const stopRuns = client.subscribe(() => {
      const state = client.get();
      const session = state.activeSessionId;
      const draft = session === undefined ? "" : selectDraft(state, session);
      if (draft !== lastDraft) {
        lastDraft = draft;
        idle.touch();
      }
      const runId =
        session === undefined ? undefined : state.entities.sessions[session]?.runIds.at(-1);
      const status = runId === undefined ? undefined : state.entities.runs[runId]?.status;
      const marker = `${runId ?? ""}:${status ?? ""}`;
      if (marker === lastRun) return;
      lastRun = marker;
      patch({ running: status === "running" });
      idle.arm();
      if (status !== undefined && status !== "running") refreshQuietly();
    });
    refreshQuietly();
    return () => {
      stopNotices?.();
      stopRuns();
      idle.disarm();
    };
  }

  function dismissSide(): void {
    const side = ui.get().side;
    if (side?.phase === "asking") void control.side?.cancel(side.id);
    patch({ side: undefined });
  }

  async function move(to: string): Promise<ActionResult> {
    const from = app.get().runtime?.workspace ?? "";
    patch({ move: { phase: "moving", from, to } });
    const result = await control.changeDirectory?.(to);
    if (result === undefined) {
      patch({ move: { phase: "failed", reason: "this runtime cannot change directory" } });
      return unsupported("change directory");
    }
    if (!result.ok) {
      patch({ move: { phase: "failed", reason: result.reason } });
      return result;
    }
    app.set((state) => ({
      ...state,
      runtime: {
        ...(state.runtime ?? { profile: result.profile }),
        profile: result.profile,
        workspace: result.workspace,
      },
      context: undefined,
    }));
    if (result.sessionId !== undefined) client.switchSession(result.sessionId);
    dismissSide();
    patch({ move: { phase: "idle" }, compact: { phase: "idle" } });
    reported.clear();
    autoStagedFor = undefined;
    return { ok: true, message: `now in ${result.workspace}` };
  }

  const clear = createClear({
    client,
    control,
    config,
    ui,
    running: runningNow,
    reset: () => {
      patch({ compact: { phase: "idle" } });
      reported.clear();
      autoStagedFor = undefined;
    },
    refresh: refreshQuietly,
  });

  const handlers: SessionCommands["handlers"] = {
    [SESSION_ACTIONS.clear]: (_argument, context) => clear.run(context?.running === true),
    [SESSION_ACTIONS.clearConfirm]: () => clear.confirm(),
    [SESSION_ACTIONS.clearCancel]: () => clear.cancel(),
    async [SESSION_ACTIONS.cd](argument, context) {
      const input = argument?.trim() ?? "";
      if (input === "") return { ok: false, reason: "usage: /cd <directory>" };
      if (control.changeDirectory === undefined) return unsupported("change directory");
      if (context?.running === true || runningNow()) {
        return { ok: false, reason: "stop the run before moving the session" };
      }
      const from = app.get().runtime?.workspace ?? process.cwd();
      const found = resolveDirectory(input, from);
      if (!found.ok) {
        patch({ move: { phase: "failed", reason: found.reason } });
        return found;
      }
      if (found.path === from) return { ok: false, reason: `already in ${from}` };
      const state = client.get();
      const session = state.activeSessionId;
      // The composer still holds the `/cd` line being run: that is the command, not a draft.
      const draft = (state.ui[session ?? ""]?.draft ?? "").trim();
      // Client notices (a plugin failure, a "moved" note) are system messages: only a conversation
      // turn makes the session worth asking about.
      const talked = (state.entities.sessions[session ?? ""]?.messageIds ?? []).some(
        (id) => state.entities.messages[id]?.role !== "system",
      );
      const dirty =
        session !== undefined &&
        (talked || (draft !== "" && !draft.startsWith(config.get().composer.slashPrefix)));
      const mode = config.get().session.cd.confirm;
      if (mode === "always" || (mode === "dirty" && dirty)) {
        patch({ move: { phase: "confirm", from, to: found.path } });
        return { ok: true, message: "confirm the move" };
      }
      return move(found.path);
    },
    [SESSION_ACTIONS.cdConfirm]() {
      const current = ui.get().move;
      return current.phase === "confirm"
        ? move(current.to)
        : { ok: false, reason: "no move is waiting for confirmation" };
    },
    [SESSION_ACTIONS.cdCancel]() {
      patch({ move: { phase: "idle" } });
      return { ok: true };
    },
    async [SESSION_ACTIONS.compact](argument, context) {
      if (control.compact === undefined) return unsupported("compact the conversation");
      if (context?.running === true || runningNow()) {
        return { ok: false, reason: "wait for the run to finish or stop it first" };
      }
      const text = argument?.trim() ?? "";
      const shake = text === "shake" || text.startsWith("shake ");
      const instructions = shake ? text.slice(5).trim() : text;
      const result = await control.compact({
        ...(instructions === "" ? {} : { instructions }),
        ...(shake ? { method: "shake" as const } : {}),
      });
      if (result.ok) patch({ compact: { phase: "queued" } });
      else patch({ compact: { phase: "failed", reason: result.reason } });
      return result;
    },
    async [SESSION_ACTIONS.compactCancel]() {
      const result =
        (await control.compact?.({ cancel: true })) ?? unsupported("cancel a compaction");
      if (result.ok) patch({ compact: { phase: "idle" } });
      return result;
    },
    async [SESSION_ACTIONS.compactAllow]() {
      return (
        (await control.decideCompaction?.("once")) ?? unsupported("answer a compaction request")
      );
    },
    async [SESSION_ACTIONS.compactDecline]() {
      const result =
        (await control.decideCompaction?.("decline")) ?? unsupported("answer a compaction request");
      if (result.ok) patch({ compact: { phase: "idle" } });
      return result;
    },
    [SESSION_ACTIONS.side](argument) {
      if (control.side === undefined) return unsupported("answer side questions");
      const question = argument?.trim() ?? "";
      if (question === "") {
        if (ui.get().side === undefined) return { ok: false, reason: "usage: /side <question>" };
        dismissSide();
        return { ok: true };
      }
      const previous = ui.get().side;
      if (previous?.phase === "asking") void control.side.cancel(previous.id);
      const id = `side-${++sequence}-${randomUUID()}`;
      patch({ side: { id, question, phase: "asking", text: "" } });
      const asking = control.side;
      void (async () => {
        const context = sideContext(client.get(), config.get().session.side.contextChars);
        const outcome = await asking.ask(id, question, context);
        // A dismissed or replaced question has nothing left to show.
        if (ui.get().side?.id !== id) return;
        patch({ side: sideAnswer(id, question, outcome) });
      })();
      return { ok: true };
    },
    async [SESSION_ACTIONS.sideStop]() {
      const side = ui.get().side;
      if (side?.phase !== "asking") return { ok: false, reason: "no side question is running" };
      return (await control.side?.cancel(side.id)) ?? unsupported("answer side questions");
    },
    async [SESSION_ACTIONS.sideSteer]() {
      const side = ui.get().side;
      if (side?.phase !== "answered") return { ok: false, reason: "no side answer to steer with" };
      if (control.steer === undefined) return unsupported("steer a running turn");
      if (!runningNow()) return { ok: false, reason: "no turn is running to steer" };
      const result = await control.steer(side.text);
      if (result.ok) dismissSide();
      return result;
    },
    [SESSION_ACTIONS.sideDismiss]() {
      dismissSide();
      return { ok: true };
    },
  };

  return { ui, handlers, watch };
}
