import type { SypiConfig } from "../../config/schema.ts";
import type {
  Allowance,
  Contributors,
  Receipt,
  SavedRequest,
  SavedRequestsControl,
} from "../../runtime/saved-requests.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";

/** What a read of one piece of evidence has come to. */
export type Read = "idle" | "loading" | "ready" | "failed" | "mismatch" | "unsupported";

export interface SavedState {
  readonly open: boolean;
  /** Which of the three nested views shows: the list, one request's receipts, its contributors. */
  readonly level: "list" | "receipt" | "contributors";
  readonly list: Read;
  readonly requests: readonly SavedRequest[];
  /** Continues with older requests; `undefined` once the catalogue is exhausted. */
  readonly cursor: string | undefined;
  readonly selected: number;
  readonly receipt: Read;
  readonly receiptData: Receipt | undefined;
  readonly call: number;
  /** The allowance as last observed; kept, marked stale, when a refresh fails. */
  readonly allowance: Allowance | undefined;
  readonly allowanceFailed: boolean;
  readonly contributors: Read;
  readonly contributorData: Contributors | undefined;
  readonly contributorRequest: number;
  readonly contributorAt: number;
}

const CLOSED: SavedState = {
  open: false,
  level: "list",
  list: "idle",
  requests: [],
  cursor: undefined,
  selected: 0,
  receipt: "idle",
  receiptData: undefined,
  call: 0,
  allowance: undefined,
  allowanceFailed: false,
  contributors: "idle",
  contributorData: undefined,
  contributorRequest: 0,
  contributorAt: 0,
};

const OPENED: SavedState = { ...CLOSED, open: true };

const mismatch = (error: unknown): Read =>
  error instanceof Error && /mismatch|another/u.test(error.message) ? "mismatch" : "failed";

const clamp = (value: number, size: number): number => Math.min(Math.max(0, value), size - 1);

/** The saved request view: its state and the explicit reads and moves of the keys and buttons. */
export interface SavedRequests {
  readonly state: Store<SavedState>;
  dispose(): void;
  open(): void;
  /** One level back; closes from the list. */
  back(): void;
  refresh(): Promise<void>;
  /** Older requests, appended after those already listed. */
  more(): Promise<void>;
  select(delta: number): void;
  /** Opens the selected request and reads its receipts. */
  openReceipt(): Promise<void>;
  readReceipt(): Promise<void>;
  /** The previous or next call of a receipt, or contributor request. */
  step(delta: number): void;
  /** Moves within the open request's contributors; `absolute` jumps to the index. */
  contributor(delta: number, absolute?: boolean): void;
  inspect(): Promise<void>;
}

/**
 * The saved request view's state and the reads behind it. Every read is explicit; an answer that
 * arrives after the view was closed, left, or its session changed is dropped.
 */
export function createSavedRequests(deps: {
  readonly control: () => SavedRequestsControl | undefined;
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
}): SavedRequests {
  const state = createStore<SavedState>(CLOSED);
  let epoch = 0;
  const patch = (change: Partial<SavedState>): void => state.set((s) => ({ ...s, ...change }));
  const reset = (next: SavedState): void => {
    epoch++;
    state.set(next);
  };
  /** Runs `read`, applies `done` only while the view is still where it was asked. */
  async function guarded<T>(
    read: () => Promise<T>,
    done: (value: T) => void,
    failed: (error: unknown) => void,
  ): Promise<void> {
    const asked = epoch;
    let value: T;
    try {
      value = await read();
    } catch (error) {
      if (asked === epoch) failed(error);
      return;
    }
    if (asked === epoch) done(value);
  }
  const session = (): string | undefined => deps.client.get().activeSessionId;
  let openedIn: string | undefined;
  const stop = deps.client.subscribe(() => {
    const now = deps.client.get();
    const approval = Object.values(now.entities.approvals).some((a) => a.status === "pending");
    if (state.get().open && (now.activeSessionId !== openedIn || approval)) reset(CLOSED);
  });
  const selectedId = (): string | undefined => {
    const s = state.get();
    return s.requests[s.selected]?.submissionId;
  };
  const self: SavedRequests = {
    state,
    dispose(): void {
      stop();
      epoch++;
    },
    open(): void {
      openedIn = session();
      reset({ ...OPENED, list: deps.control() === undefined ? "unsupported" : "idle" });
    },
    back(): void {
      const s = state.get();
      if (s.level === "contributors") {
        reset({ ...s, level: "receipt", contributors: "idle", contributorData: undefined });
      } else if (s.level === "receipt") {
        reset({
          ...s,
          level: "list",
          receipt: "idle",
          receiptData: undefined,
          call: 0,
          allowance: undefined,
          allowanceFailed: false,
        });
      } else reset(CLOSED);
    },
    async refresh(): Promise<void> {
      const control = deps.control();
      const s = state.get();
      if (control === undefined || s.list === "loading" || s.receipt === "loading") return;
      if (s.level === "receipt") return self.readReceipt();
      if (s.level !== "list") return;
      patch({ list: "loading", requests: [], cursor: undefined, selected: 0 });
      await guarded(
        () => control.page(),
        (page) => patch({ list: "ready", requests: page.requests, cursor: page.cursor }),
        () => patch({ list: "failed" }),
      );
    },
    async more(): Promise<void> {
      const control = deps.control();
      const s = state.get();
      if (control === undefined || s.level !== "list" || s.cursor === undefined) return;
      if (s.list === "loading") return;
      const cursor = s.cursor;
      patch({ list: "loading" });
      await guarded(
        () => control.page(cursor),
        (page) =>
          state.set((now) => ({
            ...now,
            list: "ready",
            requests: [...now.requests, ...page.requests],
            cursor: page.cursor,
          })),
        () => patch({ list: "failed" }),
      );
    },
    select(delta: number): void {
      const s = state.get();
      if (s.level === "list") patch({ selected: clamp(s.selected + delta, s.requests.length) });
    },
    async openReceipt(): Promise<void> {
      const s = state.get();
      if (s.level !== "list" || selectedId() === undefined) return;
      reset({ ...s, level: "receipt", receipt: "idle", receiptData: undefined, call: 0 });
      await self.readReceipt();
    },
    async readReceipt(): Promise<void> {
      const control = deps.control();
      const id = selectedId();
      if (control === undefined || id === undefined) return;
      patch({ receipt: "loading" });
      await guarded(
        async () => {
          const receipt = await control.receipt(id);
          if (!deps.config.get().receipts.showAllowance || control.allowance === undefined) {
            return { receipt, allowance: undefined, failed: false };
          }
          try {
            return { receipt, allowance: await control.allowance(), failed: false };
          } catch {
            return { receipt, allowance: undefined, failed: true };
          }
        },
        ({ receipt, allowance, failed }) =>
          state.set((s) => ({
            ...s,
            receipt: "ready",
            receiptData: receipt,
            call: 0,
            allowance: failed ? s.allowance : allowance,
            allowanceFailed: failed,
          })),
        (error) =>
          state.set((s) => ({
            ...s,
            receipt: mismatch(error),
            // Last known evidence stays on screen, marked stale by the failure.
            allowanceFailed: s.allowance !== undefined,
          })),
      );
    },
    step(delta: number): void {
      const s = state.get();
      if (s.level === "receipt" && s.receiptData !== undefined) {
        patch({ call: clamp(s.call + delta, s.receiptData.calls.length) });
      } else if (s.level === "contributors" && s.contributorData !== undefined) {
        patch({
          contributorRequest: clamp(
            s.contributorRequest + delta,
            s.contributorData.requests.length,
          ),
          contributorAt: 0,
        });
      }
    },
    contributor(delta: number, absolute = false): void {
      const s = state.get();
      if (s.level !== "contributors") return;
      const count = s.contributorData?.requests[s.contributorRequest]?.contributors.length ?? 0;
      patch({ contributorAt: clamp(absolute ? delta : s.contributorAt + delta, count) });
    },
    async inspect(): Promise<void> {
      const control = deps.control();
      const s = state.get();
      const id = selectedId();
      if (s.level !== "receipt" || id === undefined || s.contributors === "loading") return;
      if (control?.contributors === undefined) {
        patch({ level: "contributors", contributors: "unsupported" });
        return;
      }
      const read = control.contributors.bind(control);
      patch({
        level: "contributors",
        contributors: "loading",
        contributorData: undefined,
        contributorRequest: 0,
        contributorAt: 0,
      });
      await guarded(
        () => read(id),
        (data) => patch({ contributors: "ready", contributorData: data }),
        (error) => patch({ contributors: mismatch(error) }),
      );
    },
  };
  return self;
}
