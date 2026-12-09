import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type {
  Allowance,
  Contributors,
  Receipt,
  ReceiptCall,
  SavedRequest,
  SavedRequestPage,
  SavedRequestsControl,
} from "../../../../../apps/sypi/src/runtime/saved-requests.ts";
import { mountFeature } from "../testing.tsx";
import { RECEIPTS_OPEN, usageFeature } from "../../../../../apps/sypi/src/features/usage/index.tsx";

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

export function deferred<T>(): Deferred<T> {
  const settle: { resolve?: (value: T) => void; reject?: (error: Error) => void } = {};
  const promise = new Promise<T>((done, fail) => {
    settle.resolve = done;
    settle.reject = fail;
  });
  return {
    promise,
    resolve: (value) => settle.resolve?.(value),
    reject: (error) => settle.reject?.(error),
  };
}

export const request = (n: number, state: SavedRequest["state"] = "completed"): SavedRequest => ({
  submissionId: `sub-${n}`,
  sequence: String(n),
  state,
});

export const call = (effectId: string, change: Partial<ReceiptCall> = {}): ReceiptCall => ({
  effectId,
  provider: "responses",
  request: 1,
  outcome: "completed",
  status: "available",
  sequence: "2",
  costUsd: null,
  finishedAt: null,
  startedAt: null,
  firstTokenAt: null,
  counts: [
    { field: "inputTokens", value: 120 },
    { field: "reasoningOutputTokens", value: null },
  ],
  reviewer: undefined,
  ...change,
});

export const receipt = (
  calls: readonly ReceiptCall[],
  status: Receipt["status"] = "available",
): Receipt => ({
  status,
  calls,
});

/** A saved request control the test steers; every read is recorded. */
export class FakeSaved implements SavedRequestsControl {
  readonly pageCalls: (string | undefined)[] = [];
  readonly receiptCalls: string[] = [];
  readonly contributorCalls: string[] = [];
  pages: Readonly<Record<string, SavedRequestPage>> = {
    "": { requests: [request(3), request(2), request(1)], cursor: undefined },
  };
  receipts: Readonly<Record<string, () => Promise<Receipt>>> = {};
  contributorReads: Readonly<Record<string, () => Promise<Contributors>>> = {};
  allowanceRead: (() => Promise<Allowance | undefined>) | undefined;
  readonly contributors = (id: string): Promise<Contributors> => {
    this.contributorCalls.push(id);
    const read = this.contributorReads[id];
    return read === undefined ? Promise.reject(new Error("none")) : read();
  };
  readonly allowance = (): Promise<Allowance | undefined> =>
    this.allowanceRead === undefined ? Promise.resolve(undefined) : this.allowanceRead();
  page(cursor?: string): Promise<SavedRequestPage> {
    this.pageCalls.push(cursor);
    const page = this.pages[cursor ?? ""];
    return page === undefined ? Promise.reject(new Error("no page")) : Promise.resolve(page);
  }
  receipt(id: string): Promise<Receipt> {
    this.receiptCalls.push(id);
    const read = this.receipts[id];
    return read === undefined ? Promise.reject(new Error("none")) : read();
  }
}

const unmounts: (() => Promise<void>)[] = [];
export async function unmountSaved(): Promise<void> {
  for (const undo of unmounts.splice(0)) await undo();
}

/** Mounts the usage feature with `saved` as the runtime's saved request control (or none). */
export async function mountSaved(
  saved: SavedRequestsControl | undefined,
  options: {
    readonly columns?: number;
    readonly now?: () => number;
    readonly shellRows?: boolean;
  } = {},
) {
  const control = { savedRequests: saved } as unknown as RuntimeControl;
  const m = await mountFeature(
    usageFeature({ control, ...(options.now === undefined ? {} : { now: options.now }) }),
    ["transcript", "composer"],
    {
      columns: options.columns ?? 120,
      shellRows: options.shellRows ?? false,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  unmounts.push(() => m.view.unmount());
  m.client.switchSession("s1");
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  const open = async (): Promise<void> => {
    await m.actions.run(RECEIPTS_OPEN);
    await m.settle();
  };
  const frame = (): string => m.view.frame();
  /** The screen with wrapped lines joined, for text that may break across rows. */
  const flat = (): string => frame().replaceAll(/\s+/gu, " ");
  const lines = (): string[] => frame().split("\n");
  return { ...m, keys, open, frame, flat, lines };
}
