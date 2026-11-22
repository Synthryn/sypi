import { randomUUID } from "node:crypto";
import type { ActionResult, ActionSpec } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ContextView, RuntimeControl, SideUsage } from "../../runtime/control.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { UiEvent } from "../../state/events.ts";
import { createStore, type Store } from "../../state/store.ts";
import { resolveDirectory } from "./directory.ts";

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
export type CompactUi =
  | { readonly phase: "idle" }
  | { readonly phase: "queued" }
  | { readonly phase: "autoQueued"; readonly percent: number }
  | { readonly phase: "running" }
  | { readonly phase: "awaiting" }
  | { readonly phase: "failed"; readonly reason: string };

export type MoveUi =
  | { readonly phase: "idle" }
  | { readonly phase: "confirm"; readonly from: string; readonly to: string }
  | { readonly phase: "moving"; readonly from: string; readonly to: string }
  | { readonly phase: "failed"; readonly reason: string };

export interface SessionUi {
  readonly side: SideUi | undefined;
  readonly compact: CompactUi;
  readonly move: MoveUi;
}

export const SESSION_ACTIONS = {
  cd: "workspace.cd",
  cdConfirm: "workspace.cd.confirm",
  cdCancel: "workspace.cd.cancel",
  compact: "session.compact",
  compactCancel: "session.compact.cancel",
  compactAllow: "session.compact.allow",
  compactDecline: "session.compact.decline",
  side: "session.side",
  sideStop: "session.side.stop",
  sideDismiss: "session.side.dismiss",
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
export const percentOf = (ratio: number | null): number | undefined =>
  ratio === null ? undefined : Math.round(ratio * 100);

/** `{name}` placeholders replaced from `values`. */
export const fill = (template: string, values: Readonly<Record<string, string | number>>): string =>
  template.replace(/\{(\w+)\}/gu, (whole, name: string) => String(values[name] ?? whole));

/** The receipt line under a side answer; empty when the template is empty or nothing was reported. */
export function sideReceipt(
  usage: SideUsage | undefined,
  settings: SypiConfig["session"]["side"],
): string {
  if (usage === undefined || settings.receipt === "") return "";
  const count = (value: number | null) =>
    value === null ? settings.receiptUnknown : value.toLocaleString("en-US");
  return fill(settings.receipt, {
    input: count(usage.inputTokens),
    output: count(usage.outputTokens),
    total: count(usage.totalTokens),
    cost:
      usage.costUsd === null
        ? ""
        : fill(settings.receiptCost, {
            amount: usage.costUsd.toFixed(usage.costUsd < 0.01 ? 4 : 2),
          }),
  });
}

const firstLines = (text: string, max: number): string => {
  const lines = text.trim().split("\n");
  return lines.length <= max ? lines.join("\n") : `${lines.slice(0, max).join("\n")}\n\u2026`;
};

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

  function markCompaction(view: ContextView): void {
    const sessionId = client.get().activeSessionId;
    if (sessionId === undefined || view.summary === undefined) return;
    const settings = config.get().session;
    const head = fill(settings.compactMarker, { count: view.replaced ?? 0 });
    const body = settings.compactShowSummary
      ? `${head}\n\n${firstLines(view.summary, settings.compactMaxSummaryLines)}`
      : head;
    // Queued runtime events must land first so the cursor is current.
    client.flush();
    const cursor = client.get().entities.sessions[sessionId]?.cursor ?? 0;
    const messageId = `compaction-${view.requestId}`;
    const events: UiEvent[] = [
      { type: "message.started", sessionId, seq: cursor + 1, messageId, role: "system" },
      {
        type: "block.delta",
        sessionId,
        seq: cursor + 2,
        messageId,
        blockId: `${messageId}:text`,
        kind: "text",
        text: body,
      },
    ];
    client.push(...events);
  }

  async function refresh(): Promise<void> {
    const view = await control.context?.();
    if (view === undefined) return;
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
          markCompaction(view);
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
      case "ready": {
        const settings = config.get().session;
        if (
          settings.autoCompact &&
          percent !== undefined &&
          percent >= settings.compactThreshold &&
          ui.get().compact.phase === "idle" &&
          !runningNow() &&
          autoStagedFor !== view.requestId
        ) {
          autoStagedFor = view.requestId;
          const staged = await control.compact?.({});
          if (staged?.ok === true) patch({ compact: { phase: "autoQueued", percent } });
        }
        break;
      }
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
    const stopRuns = client.subscribe(() => {
      const state = client.get();
      const session = state.activeSessionId;
      const runId =
        session === undefined ? undefined : state.entities.sessions[session]?.runIds.at(-1);
      const status = runId === undefined ? undefined : state.entities.runs[runId]?.status;
      const marker = `${runId ?? ""}:${status ?? ""}`;
      if (marker === lastRun) return;
      lastRun = marker;
      if (status !== undefined && status !== "running") refreshQuietly();
    });
    refreshQuietly();
    return () => {
      stopNotices?.();
      stopRuns();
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

  const handlers: SessionCommands["handlers"] = {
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
      const dirty =
        session !== undefined &&
        ((state.entities.sessions[session]?.messageIds.length ?? 0) > 0 ||
          (state.ui[session]?.draft ?? "").trim() !== "");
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
      const instructions = argument?.trim();
      const result = await control.compact(
        instructions === undefined || instructions === "" ? {} : { instructions },
      );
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
        const outcome = await asking.ask(id, question);
        // A dismissed or replaced question has nothing left to show.
        if (ui.get().side?.id !== id) return;
        patch({
          side: {
            id,
            question,
            phase:
              outcome.status === "answered"
                ? "answered"
                : outcome.status === "cancelled"
                  ? "cancelled"
                  : "failed",
            text:
              outcome.status === "answered"
                ? outcome.text
                : outcome.status === "failed"
                  ? outcome.reason
                  : "",
            ...(outcome.status !== "cancelled" && outcome.usage ? { usage: outcome.usage } : {}),
          },
        });
      })();
      return { ok: true };
    },
    async [SESSION_ACTIONS.sideStop]() {
      const side = ui.get().side;
      if (side?.phase !== "asking") return { ok: false, reason: "no side question is running" };
      return (await control.side?.cancel(side.id)) ?? unsupported("answer side questions");
    },
    [SESSION_ACTIONS.sideDismiss]() {
      dismissSide();
      return { ok: true };
    },
  };

  return { ui, handlers, watch };
}
