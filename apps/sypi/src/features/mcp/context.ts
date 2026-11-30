import { randomUUID } from "node:crypto";
import type { McpContextConfig } from "../../config/domains/mcp-context.ts";
import type {
  McpConsent,
  McpConsentOffer,
  McpContextItem,
  McpContextSource,
  McpGrantDecision,
} from "../../runtime/mcp-context.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

/** What the person is being asked, with the choices the runtime issued for it. */
export interface ConsentState {
  readonly consent: McpConsent;
  readonly offers: readonly McpConsentOffer[] | undefined;
  readonly defaultId: string;
  /** A high-risk grant waits for a second, explicit press. */
  readonly confirming: McpGrantDecision | undefined;
}

export interface StoredOutput {
  readonly text: string;
  readonly offset: number;
  readonly bytes: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
}

export interface McpContextState {
  readonly open: boolean;
  readonly serverId: string | undefined;
  readonly items: readonly McpContextItem[];
  readonly next: string | undefined;
  readonly selected: string | undefined;
  readonly args: string;
  readonly loading: boolean;
  readonly pending: string | undefined;
  readonly consent: ConsentState | undefined;
  readonly stored: StoredOutput | undefined;
  /** The one line that says what just happened or what is waiting. */
  readonly status: string;
}

export interface McpContext {
  readonly state: Store<McpContextState>;
  readonly open: (serverId: string) => void;
  readonly close: () => void;
  readonly load: (cursor?: string) => Promise<void>;
  readonly select: (reference: string) => void;
  readonly setArgs: (text: string) => void;
  /** Retrieve the selected resource or prompt: the runtime asks for consent first. */
  readonly retrieve: () => Promise<void>;
  /** Run a mapped prompt command with its arguments, then put the result in the composer. */
  readonly runCommand: (
    serverId: string,
    command: string,
    args: Readonly<Record<string, string>>,
  ) => Promise<void>;
  readonly answer: (decision: McpGrantDecision) => Promise<void>;
  readonly cancel: () => Promise<void>;
  readonly readStored: () => Promise<void>;
  readonly nextChunk: () => Promise<void>;
}

const START: McpContextState = {
  open: false,
  serverId: undefined,
  items: [],
  next: undefined,
  selected: undefined,
  args: "{}",
  loading: false,
  pending: undefined,
  consent: undefined,
  stored: undefined,
  status: "",
};

/** The choice the runtime issued for `decision`: the exact one for once and workspace, the broad one for always. */
export function offerFor(
  consent: Pick<ConsentState, "offers" | "defaultId">,
  decision: McpGrantDecision,
): McpConsentOffer | undefined {
  const { offers, defaultId } = consent;
  if (decision === "always-all") return offers?.find((offer) => offer.scope === "all-workspaces");
  const exact = offers?.find((offer) => offer.id === defaultId);
  return decision === "always-workspace" && exact?.scope !== "workspace" ? undefined : exact;
}

/** The arguments of a prompt: a JSON object whose values are all strings. */
export function parseStringArgs(text: string): Record<string, string> | undefined {
  try {
    const value: unknown = JSON.parse(text.trim() === "" ? "{}" : text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    const entries = Object.entries(value);
    return entries.every(([, argument]) => typeof argument === "string")
      ? (Object.fromEntries(entries) as Record<string, string>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Prompt text the runtime stored, as the composer should receive it. */
function promptText(stored: string): string {
  try {
    const value: unknown = JSON.parse(stored);
    if (value !== null && typeof value === "object" && "result" in value) {
      return JSON.stringify(value.result, null, 2);
    }
  } catch {
    // Not JSON: the stored text is the prompt.
  }
  return stored;
}

/**
 * MCP context selection: advertised resources and prompts are listed without reading anything,
 * reading one asks the runtime for a consent of its own, and what comes back is stored by the
 * runtime and shown on request. Nothing here is sent to the model; a prompt command puts its result
 * in the composer for the person to read first.
 */
export function createMcpContext(deps: {
  readonly source: McpContextSource;
  readonly config: () => McpContextConfig;
  /** Puts text in the composer. */
  readonly insert: (text: string) => void;
}): McpContext {
  const { source } = deps;
  const state = createStore<McpContextState>(START);
  const patch = (next: Partial<McpContextState>): void => state.set((s) => ({ ...s, ...next }));
  /** The last operation per profile and server, so its output can be read again after closing. */
  const history = new Map<string, { operationId: string; status: string }>();
  let sequence = 0;
  let captured: string | undefined;
  const historyKey = (serverId: string): string => JSON.stringify([source.owner(), serverId]);

  /** False, with the view reset, once the profile the view was opened for is gone. */
  const current = (): boolean => {
    if (!state.get().open || captured === source.owner()) return true;
    const { pending } = state.get();
    // Best effort: the profile this view was opened for is gone and the view resets below.
    if (pending !== undefined) void source.cancel(pending);
    sequence += 1;
    patch({
      ...START,
      open: true,
      serverId: state.get().serverId,
      status: deps.config().staleOwner,
    });
    return false;
  };

  const readOriginal = async (operationId: string, offset: number): Promise<string | undefined> => {
    const token = ++sequence;
    const labels = deps.config();
    const value = await source.original(operationId, offset);
    if (token !== sequence) return undefined;
    if (value.status !== "available") {
      patch({
        stored: undefined,
        status: value.status === "failed" ? value.reason : labels.storedGone,
      });
      return undefined;
    }
    patch({
      stored: {
        text: value.text,
        offset: value.offset,
        bytes: value.bytes,
        totalBytes: value.totalBytes,
        truncated: value.truncated,
      },
      status: fill(labels.storedStatus, {
        source: value.serverId,
        from: value.offset,
        to: value.offset + value.bytes,
        total: value.totalBytes,
      }),
    });
    return value.text;
  };

  /** Reads the choices the runtime issued for `consent` and shows them, unless it was replaced. */
  const showOffers = async (operationId: string, consent: McpConsent): Promise<void> => {
    const offered = await consent.offers();
    const open = state.get().consent;
    if (state.get().pending !== operationId || open?.consent !== consent) return;
    if (offered.ok) {
      patch({ consent: { ...open, offers: offered.offers, defaultId: offered.defaultId } });
    } else patch({ status: deps.config().offersFailed });
  };

  const run = async (
    serverId: string,
    reference: string,
    args: Readonly<Record<string, string>>,
    command?: string,
  ): Promise<void> => {
    const labels = deps.config();
    const owner = source.owner();
    if (owner === undefined || state.get().pending !== undefined) return;
    if (!state.get().open || state.get().serverId !== serverId) {
      patch({ ...START, open: true, serverId, args: state.get().args });
    }
    captured = owner;
    const operationId = randomUUID();
    history.set(historyKey(serverId), { operationId, status: "pending" });
    patch({
      pending: operationId,
      consent: undefined,
      stored: undefined,
      status: labels.waitingStatus,
    });
    const outcome = await source.invoke(
      { operationId, serverId, reference, arguments: args },
      (consent) => {
        if (state.get().pending !== operationId) return;
        patch({ consent: { consent, offers: undefined, defaultId: "", confirming: undefined } });
        void showOffers(operationId, consent);
      },
    );
    const record = history.get(historyKey(serverId));
    const mine = record?.operationId === operationId;
    if (outcome.status === "stale") {
      if (mine && record !== undefined)
        history.set(historyKey(serverId), { ...record, status: "unknown" });
      return void current();
    }
    const message =
      outcome.status === "unknown"
        ? labels.unknownOutcome
        : fill(labels.outcomeStatus, {
            status: outcome.status,
            reason: outcome.reason === undefined ? "" : ` · ${outcome.reason}`,
          });
    if (mine) history.set(historyKey(serverId), { operationId, status: outcome.status });
    // Closed (or replaced) while waiting: the outcome is kept for reading, not shown.
    if (state.get().pending !== operationId) return;
    patch({ pending: undefined, consent: undefined, status: message });
    if (outcome.status !== "completed") return;
    const text = await readOriginal(operationId, 0);
    if (text === undefined || command === undefined || !labels.insertPrompts) return;
    let whole = text;
    for (let more = state.get().stored; more?.truncated === true;) {
      const chunk = await source.original(operationId, more.offset + more.bytes);
      if (chunk.status !== "available") return;
      whole += chunk.text;
      more = chunk;
    }
    deps.insert(
      `${fill(labels.promptHeader, { command, server: serverId })}\n${promptText(whole)}`,
    );
    patch({ status: labels.promptInserted });
  };

  return {
    state,
    open(serverId) {
      captured = source.owner();
      const prior = history.get(historyKey(serverId));
      patch({
        ...START,
        open: true,
        serverId,
        status:
          prior === undefined
            ? deps.config().idleStatus
            : prior.status === "pending"
              ? deps.config().closedPending
              : fill(deps.config().outcomeStatus, { status: prior.status, reason: "" }),
      });
    },
    close() {
      const { pending, serverId } = state.get();
      if (pending !== undefined && serverId !== undefined) {
        history.set(historyKey(serverId), { operationId: pending, status: "unknown" });
        // Best effort: closing never waits on the server; the operation is recorded as unknown above.
        void source.cancel(pending);
      }
      sequence += 1;
      patch({ ...START, args: state.get().args });
    },
    async load(cursor) {
      const { serverId } = state.get();
      if (serverId === undefined || !current() || state.get().loading) return;
      const token = ++sequence;
      patch({ loading: true, status: deps.config().loadingStatus });
      const page = await source.page(serverId, cursor);
      if (token !== sequence) return;
      patch(
        page.ok
          ? {
              loading: false,
              items: page.items,
              next: page.next,
              selected: page.items[0]?.reference,
              status: deps.config().loadedStatus,
            }
          : {
              loading: false,
              items: [],
              next: undefined,
              selected: undefined,
              status: deps.config().failedStatus,
            },
      );
    },
    select: (reference) => patch({ selected: reference }),
    setArgs: (args) => patch({ args }),
    async retrieve() {
      const { serverId, selected, items, args } = state.get();
      const item = items.find((candidate) => candidate.reference === selected);
      if (serverId === undefined || item === undefined || !current()) return;
      const parsed = item.family === "prompt" ? parseStringArgs(args) : {};
      if (parsed === undefined) return patch({ status: deps.config().argumentsInvalid });
      await run(serverId, item.reference, parsed);
    },
    runCommand: (serverId, command, args) => run(serverId, `command:${command}`, args, command),
    async answer(decision) {
      const open = state.get().consent;
      const labels = deps.config();
      if (open === undefined || !current()) return;
      const offer = offerFor(open, decision);
      if (offer === undefined) return patch({ status: labels.offersFailed });
      if (decision !== "deny" && offer.highRisk && open.confirming !== decision) {
        return patch({ consent: { ...open, confirming: decision } });
      }
      const result = await open.consent.decide(decision, offer.id, offer.highRisk);
      if (state.get().consent?.consent !== open.consent) return;
      patch(
        result.ok
          ? { consent: undefined, status: labels.decidedStatus }
          : { status: result.reason },
      );
    },
    async cancel() {
      const { pending } = state.get();
      if (pending !== undefined) await source.cancel(pending);
    },
    async readStored() {
      const { serverId } = state.get();
      if (serverId === undefined || !current()) return;
      const record = history.get(historyKey(serverId));
      if (record === undefined) return patch({ status: deps.config().storedGone });
      await readOriginal(record.operationId, 0);
    },
    async nextChunk() {
      const { serverId, stored } = state.get();
      if (serverId === undefined || stored === undefined || !stored.truncated || !current()) return;
      const record = history.get(historyKey(serverId));
      if (record !== undefined)
        await readOriginal(record.operationId, stored.offset + stored.bytes);
    },
  };
}
