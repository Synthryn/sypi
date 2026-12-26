import { estimateRequestTokensFromBytes } from "../../../../../packages/runtime/src/context/capacity.ts";
import type { ContextBlock } from "../../../../../packages/protocol/src/session-catalog.ts";
import type { ContextViewConfig } from "../../config/domains/context-view.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

interface ContextViewerState {
  readonly open: boolean;
  readonly status: "loading" | "ready" | "unavailable";
  readonly blocks: readonly ContextBlock[];
  /** Estimated tokens of the system and instructions block; `undefined` when it cannot be read. */
  readonly systemTokens: number | undefined;
  /** The turn whose drop waits for the user's answer. */
  readonly confirming: string | undefined;
  readonly notice: string | undefined;
  readonly error: string | undefined;
}

const CLOSED: ContextViewerState = {
  open: false,
  status: "loading",
  blocks: [],
  systemTokens: undefined,
  confirming: undefined,
  notice: undefined,
  error: undefined,
};

/** The sizes are estimates: the runtime's own bytes-per-token rule. */
export const tokensOfText = (text: string): number =>
  estimateRequestTokensFromBytes(new TextEncoder().encode(text).length).tokens;

export interface ContextViewer {
  readonly state: Store<ContextViewerState>;
  open(): Promise<void>;
  close(): void;
  /** Reads the blocks again when the runtime reports a change; nothing while closed. */
  refresh(): Promise<void>;
  /** Asks to leave `turn` out of future context (drops at once when confirming is off). */
  requestDrop(turn: string): Promise<void>;
  confirmDrop(): Promise<void>;
  cancelDrop(): void;
}

export function createContextViewer(deps: {
  readonly control: () => RuntimeControl;
  readonly config: () => ContextViewConfig;
  /** A run is active: nothing is dropped while one is. */
  readonly running: () => boolean;
}): ContextViewer {
  const state = createStore<ContextViewerState>(CLOSED);
  const patch = (next: Partial<ContextViewerState>): void => state.set((s) => ({ ...s, ...next }));
  let epoch = 0;

  async function read(): Promise<void> {
    const mine = epoch;
    const { contextBlocks, instructionPreview } = deps.control();
    if (contextBlocks === undefined) {
      patch({ status: "unavailable", blocks: [] });
      return;
    }
    try {
      const [blocks, preview] = await Promise.all([
        contextBlocks.list(),
        instructionPreview?.().catch(() => undefined),
      ]);
      if (mine !== epoch) return;
      patch({
        status: "ready",
        blocks,
        systemTokens: preview?.status === "ready" ? tokensOfText(preview.text) : undefined,
      });
    } catch (error) {
      if (mine === epoch) {
        patch({ status: "ready", error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  async function confirmDrop(): Promise<void> {
    const turn = state.get().confirming;
    patch({ confirming: undefined });
    const control = deps.control().contextBlocks;
    if (turn === undefined || control === undefined) return;
    const words = deps.config();
    if (deps.running()) {
      patch({ error: words.runningNote, notice: undefined });
      return;
    }
    const result = await control.drop(turn);
    if (result.ok) patch({ notice: words.dropDone, error: undefined });
    else patch({ error: fill(words.dropFailed, { reason: result.reason }), notice: undefined });
    await read();
  }

  return {
    state,
    async open() {
      epoch++;
      patch({ ...CLOSED, open: true });
      await read();
    },
    async refresh() {
      if (state.get().open) await read();
    },
    close() {
      epoch++;
      patch({ open: false, confirming: undefined });
    },
    async requestDrop(turn) {
      if (deps.running()) {
        patch({ error: deps.config().runningNote, notice: undefined });
        return;
      }
      patch({ confirming: turn, notice: undefined, error: undefined });
      if (!deps.config().confirmDrop) await confirmDrop();
    },
    confirmDrop,
    cancelDrop: () => patch({ confirming: undefined }),
  };
}
