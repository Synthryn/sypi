import { countsOf, type Receipt, type SavedRequestPage } from "../../runtime/saved-requests.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { tokensPerSecond } from "../ledger/rollups.ts";
import { createStore, type Store } from "../../state/create-store.ts";

/** What the client saw happen to one message: when, under which model, how long the reply took. */
export interface TurnMeta {
  /** Absent for a saved reply whose receipt has not (or never) told the time. */
  readonly at?: number;
  /** The model in use when an assistant reply began. */
  readonly model?: string;
  /** Start of the turn this reply answers (the request's time), for the reply's duration. */
  readonly startedAt?: number;
  readonly endedAt?: number;
  /** Tokens the provider reported for the reply; absent until its receipt is read. */
  readonly tokens?: number;
  /** Input tokens, and those the provider read from its cache; absent where the provider reports no cache reads. */
  readonly input?: number;
  readonly cacheRead?: number;
  /** What the provider billed for the reply, in USD; absent where it reports no cost. */
  readonly cost?: number;
  /** `cost` includes an estimate from listed prices. */
  readonly costEstimated?: boolean;
  /** Milliseconds from sending the request to its first answer text. */
  readonly ttftMs?: number;
  /** Output tokens per second over the generation window. */
  readonly tokensPerSecond?: number;
  /** The run behind this reply was stopped before it finished. */
  readonly stopped?: boolean;
}

export type TurnMetas = Readonly<Record<string, TurnMeta>>;

/** A batch of this many new messages or fewer is somebody typing or a reply streaming, not a history load. */
const LIVE_BATCH = 4;
/** Receipts read at once while a saved session is hydrated. */
const RECEIPT_READERS = 8;

const sum = (values: readonly (number | null)[]): number | undefined =>
  values.every((value) => value !== null)
    ? values.reduce<number>((a, b) => a + (b ?? 0), 0)
    : undefined;

/** Tokens of one reply: per call the provider's total, else its input and output counts. */
export function tokensOf(receipt: Receipt): number | undefined {
  let total: number | undefined;
  for (const call of receipt.calls) {
    if (call.reviewer !== undefined) continue;
    const counts = countsOf(call);
    const one =
      sum([counts.inputTokens, counts.outputTokens]) ??
      call.counts.find((entry) => entry.field === "totalTokens")?.value;
    if (one !== null && one !== undefined) total = (total ?? 0) + one;
  }
  return total;
}

/** Input tokens of a reply and how many the provider read from its cache; empty where no call reports cache reads. */
export function cacheOf(receipt: Receipt): { input?: number; cacheRead?: number } {
  let input: number | undefined;
  let cacheRead: number | undefined;
  for (const call of receipt.calls) {
    if (call.reviewer !== undefined) continue;
    const counts = countsOf(call);
    if (counts.cachedInputTokens === null) continue;
    cacheRead = (cacheRead ?? 0) + counts.cachedInputTokens;
    input = (input ?? 0) + (counts.inputTokens ?? 0);
  }
  return {
    ...(input === undefined ? {} : { input }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
  };
}

/** Cost, time to first word and generation speed of a reply, each only where the receipt carries what it needs. */
export function speedOf(receipt: Receipt): {
  readonly cost?: number;
  /** `cost` includes an estimate from listed prices. */
  readonly costEstimated?: boolean;
  readonly ttftMs?: number;
  readonly tokensPerSecond?: number;
} {
  const calls = receipt.calls.filter((call) => call.reviewer === undefined);
  const costs = calls.flatMap((call) => (call.costUsd === null ? [] : [call.costUsd]));
  const first = calls.find((call) => call.startedAt !== null && call.firstTokenAt !== null);
  let output = 0;
  let generating = 0;
  for (const call of calls) {
    if (call.firstTokenAt === null || call.finishedAt === null) continue;
    const tokens = countsOf(call).outputTokens;
    if (tokens === null) continue;
    output += tokens;
    generating += call.finishedAt - call.firstTokenAt;
  }
  const rate = tokensPerSecond(output, generating);
  return {
    ...(costs.length === 0 ? {} : { cost: costs.reduce((a, b) => a + b, 0) }),
    ...(calls.some((call) => call.costEstimated) ? { costEstimated: true } : {}),
    ...(first === undefined
      ? {}
      : { ttftMs: Math.max(0, (first.firstTokenAt ?? 0) - (first.startedAt ?? 0)) }),
    ...(rate === null ? {} : { tokensPerSecond: rate }),
  };
}

function spanOf(receipt: Receipt): { readonly start?: number; readonly end?: number } {
  const calls = receipt.calls.filter((call) => call.reviewer === undefined);
  const starts = calls.flatMap((call) => (call.startedAt === null ? [] : [call.startedAt]));
  const ends = calls.flatMap((call) => (call.finishedAt === null ? [] : [call.finishedAt]));
  return {
    ...(starts.length === 0 ? {} : { start: Math.min(...starts) }),
    ...(ends.length === 0 ? {} : { end: Math.max(...ends) }),
  };
}

function newestLeader(state: ClientState, sessionId: string): string | undefined {
  const ids = state.entities.sessions[sessionId]?.messageIds ?? [];
  const user = ids.findLastIndex((id) => state.entities.messages[id]?.role === "user");
  return ids.slice(user + 1).find((id) => state.entities.messages[id]?.role === "assistant");
}

export interface TurnMetaSource {
  readonly store: Store<TurnMetas>;
  dispose(): void;
}

/**
 * Notes the time and model of messages as they happen. Saved history, messages that were already
 * there when a session was first seen and messages that arrive in one large batch have no known
 * time; it stays unknown rather than being guessed. The exception is a run in flight: what it
 * brings is live, so it is timed from when it was first seen.
 */
export function createTurnMeta(deps: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly receipt: () => ((submissionId: string) => Promise<Receipt>) | undefined;
  /** Saved requests of the active session, newest first; absent where the runtime keeps none. */
  readonly requests?: () => ((cursor?: string) => Promise<SavedRequestPage>) | undefined;
  readonly now?: () => number;
}): TurnMetaSource {
  const { client, app } = deps;
  const now = deps.now ?? Date.now;
  const store = createStore<TurnMetas>({});
  const known = new Map<string, Set<string>>();
  const runs = new Map<string, string>();
  const unchanged = new Map<
    string,
    { ids: readonly string[]; runIds: readonly string[]; runs: ClientState["entities"]["runs"] }
  >();
  const patch = (id: string, next: Partial<TurnMeta>): void =>
    store.set((all) => (all[id] === undefined ? all : { ...all, [id]: { ...all[id], ...next } }));

  const stamp = (state: ClientState, all: readonly string[], fresh: readonly string[]): void => {
    const added: Record<string, TurnMeta> = {};
    const at = now();
    for (const id of fresh) {
      const role = state.entities.messages[id]?.role;
      if (role === "user") added[id] = { at };
      else if (role === "assistant") {
        // The request this reply answers: the newest user message before it that has a time.
        const asked = all
          .slice(0, all.indexOf(id))
          .findLast(
            (earlier) =>
              (added[earlier] ?? store.get()[earlier]) !== undefined &&
              state.entities.messages[earlier]?.role === "user",
          );
        const model = app.get().runtime?.model;
        added[id] = {
          at,
          ...(model === undefined ? {} : { model }),
          startedAt:
            (asked === undefined ? undefined : (added[asked] ?? store.get()[asked])?.at) ?? at,
        };
      }
    }
    if (Object.keys(added).length > 0) store.set((current) => ({ ...current, ...added }));
  };

  const finish = (state: ClientState, sessionId: string, runId: string, stopped: boolean): void => {
    const leader = newestLeader(state, sessionId);
    const meta = leader === undefined ? undefined : store.get()[leader];
    if (leader === undefined || meta === undefined || meta.endedAt !== undefined) return;
    patch(leader, { endedAt: now(), ...(stopped ? { stopped } : {}) });
    const read = deps.receipt();
    if (read === undefined) return;
    void read(runId)
      .then((receipt) => ({ tokens: tokensOf(receipt), ...cacheOf(receipt), ...speedOf(receipt) }))
      .then(({ tokens, ...cache }) =>
        patch(leader, { ...(tokens === undefined ? {} : { tokens }), ...cache }),
      )
      .catch(() => undefined); // no receipt, no token count: the rest of the header stands
  };

  /** Saved replies take the time, duration and tokens their receipts recorded. */
  const hydrated = new Map<string, readonly string[]>();
  // One hydration at a time, so its readers are the only receipt reads open.
  let hydrating = Promise.resolve();
  const hydrate = async (messages: readonly string[]): Promise<void> => {
    const page = deps.requests?.();
    const read = deps.receipt();
    if (page === undefined || read === undefined) return;
    const done: { sequence: bigint; submissionId: string }[] = [];
    let cursor: string | undefined;
    do {
      const next = await page(cursor);
      for (const request of next.requests)
        if (request.state === "completed" || request.state === "terminal")
          done.push({ sequence: BigInt(request.sequence), submissionId: request.submissionId });
      cursor = next.cursor;
    } while (cursor !== undefined);
    done.sort((a, b) => (a.sequence < b.sequence ? -1 : a.sequence > b.sequence ? 1 : 0));
    const state = client.get();
    const role = (id: string | undefined): string | undefined =>
      id === undefined ? undefined : state.entities.messages[id]?.role;
    // A saved message's id names the submission it belongs to (`user-<id>`, `assistant-<id>`, `segment-<id>-<n>`, `tool-<id>-<call>`).
    const turns = done.map(({ submissionId }) => {
      const own = messages.filter((id) => {
        const at = id.indexOf(`-${submissionId}`);
        const after = id[at + submissionId.length + 1];
        return at >= 0 && (after === undefined || after === "-");
      });
      const user = own.find((id) => role(id) === "user");
      const replies = own.filter((id) => role(id) === "assistant");
      if (user !== undefined || own[0] === undefined)
        return { request: submissionId, user, replies };
      // An imported `history-` row stands for the request: its user row and the replies before this turn's own rows belong to it.
      const first = messages.indexOf(own[0]);
      let from = first;
      while (from > 0 && role(messages[from - 1]) !== "user") from -= 1;
      if (from <= 0) return { request: submissionId, user: undefined, replies };
      const earlier = messages.slice(from, first).filter((id) => role(id) === "assistant");
      return { request: submissionId, user: messages[from - 1], replies: [...earlier, ...replies] };
    });
    const model = app.get().runtime?.model;
    const added: Record<string, TurnMeta> = {};
    // A long session has thousands of turns and the connection refuses more than 64 open requests.
    const waiting = turns
      .filter((turn) => turn.replies.some((id) => store.get()[id]?.at === undefined))
      .values();
    const reader = async (): Promise<void> => {
      for (const turn of waiting) {
        const receipt = await read(turn.request).catch(() => undefined);
        if (receipt === undefined) continue;
        const { start, end } = spanOf(receipt);
        if (end === undefined) continue;
        if (turn.user !== undefined) added[turn.user] = { at: start ?? end };
        // The receipt keeps one entry per model call, not per message: each reply takes its share of the calls, in order.
        const calls = receipt.calls.filter((call) => call.reviewer === undefined);
        turn.replies.forEach((reply, j) => {
          const from = Math.floor((j * calls.length) / turn.replies.length);
          const to = Math.max(from + 1, Math.floor(((j + 1) * calls.length) / turn.replies.length));
          const own: Receipt = { ...receipt, calls: calls.slice(from, to) };
          const span = own.calls.length === 0 ? { start, end } : spanOf(own);
          const tokens = tokensOf(own);
          const finished = span.end ?? end;
          added[reply] = {
            at: finished,
            ...(model === undefined ? {} : { model }),
            ...(span.start === undefined ? {} : { startedAt: span.start }),
            endedAt: finished,
            ...(tokens === undefined ? {} : { tokens }),
            ...cacheOf(own),
            ...speedOf(own),
          };
        });
      }
    };
    await Promise.all(Array.from({ length: RECEIPT_READERS }, reader));
    if (Object.keys(added).length === 0) return;
    store.set((all) => {
      const next = { ...all };
      // What the client saw live stands over what the receipt says.
      for (const [id, meta] of Object.entries(added))
        if (next[id]?.at === undefined) next[id] = meta;
      return next;
    });
  };

  // Per message list: a store change that touched neither the messages nor the meta need not rescan 10,000 ids.
  const stamped = new WeakMap<
    readonly string[],
    { messages: unknown; model: string; meta: unknown }
  >();
  /** A saved reply keeps its header (the model) while its time is unknown; the model may arrive after the messages. */
  const stampBare = (state: ClientState, ids: readonly string[]): void => {
    const model = app.get().runtime?.model;
    if (model === undefined) return;
    const meta = store.get();
    const seen = stamped.get(ids);
    if (seen?.messages === state.entities.messages && seen.model === model && seen.meta === meta)
      return;
    const bare = ids.filter(
      (id) => state.entities.messages[id]?.role === "assistant" && store.get()[id] === undefined,
    );
    if (bare.length > 0)
      store.set((all) => ({ ...all, ...Object.fromEntries(bare.map((id) => [id, { model }])) }));
    stamped.set(ids, { messages: state.entities.messages, model, meta: store.get() });
  };

  const sync = (): void => {
    const state = client.get();
    const active = state.activeSessionId;
    const current = active === undefined ? undefined : state.entities.sessions[active];
    // Saved history and the live window both hold replies the client never watched; each is read once per change of the list, and not while a run streams more in.
    if (
      active !== undefined &&
      current !== undefined &&
      hydrated.get(active) !== current.messageIds
    ) {
      const running = current.runIds.some((id) => state.entities.runs[id]?.status === "running");
      const timed = store.get();
      const untimed = current.messageIds.some(
        (id) => timed[id]?.at === undefined && state.entities.messages[id]?.role !== "system",
      );
      if (!running && untimed) {
        hydrated.set(active, current.messageIds);
        const ids = current.messageIds;
        hydrating = hydrating.then(() => hydrate(ids)).catch(() => undefined); // no receipts, no facts
      }
    }
    for (const session of Object.values(state.entities.sessions)) {
      stampBare(state, session.messageIds);
      // Streaming text changes the store on every delta; only new messages or runs matter here.
      const last = unchanged.get(session.id);
      if (
        last?.ids === session.messageIds &&
        last.runIds === session.runIds &&
        last.runs === state.entities.runs
      ) {
        continue;
      }
      unchanged.set(session.id, {
        ids: session.messageIds,
        runIds: session.runIds,
        runs: state.entities.runs,
      });
      const seen = known.get(session.id);
      const saved = new Set(session.historyIds);
      const added = session.messageIds.filter((id) => !saved.has(id) && !seen?.has(id));
      // A run that began since we last looked is live work.
      const running = session.runIds.some(
        (id) => !runs.has(id) && state.entities.runs[id]?.status === "running",
      );
      const small = added.length <= LIVE_BATCH;
      // A large batch is a history load; of it only the turn in flight (from its request on) is live.
      const turn = added.slice(
        Math.max(
          0,
          added.findLastIndex((id) => state.entities.messages[id]?.role === "user"),
        ),
      );
      const fresh = small && seen !== undefined ? added : running ? turn : [];
      stamp(state, session.messageIds, fresh);
      known.set(session.id, new Set(session.messageIds));
      for (const runId of session.runIds) {
        const status = state.entities.runs[runId]?.status;
        const before = runs.get(runId);
        if (status === undefined) continue;
        runs.set(runId, status);
        if (before === "running" && status !== "running")
          finish(state, session.id, runId, status === "cancelled");
      }
    }
  };
  sync();
  const stopClient = client.subscribe(sync);
  const stopApp = app.subscribe(sync);
  return {
    store,
    dispose: () => {
      stopClient();
      stopApp();
    },
  };
}
