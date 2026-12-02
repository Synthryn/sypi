import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type {
  OriginalRead,
  OriginalRef,
  OriginalWindow,
  OriginalsControl,
  PinOutcome,
  RetentionSave,
} from "../../../../../apps/sypi/src/runtime/originals.ts";
import { mountFeature } from "../testing.tsx";
import {
  ORIGINALS_OPEN,
  originalArgument,
} from "../../../../../apps/sypi/src/features/originals/argument.ts";
import { originalsFeature } from "../../../../../apps/sypi/src/features/originals/index.tsx";

export const REF: OriginalRef = { submissionId: "request-a", effectId: "call-a" };

/** An originals control the test steers; every call is recorded. */
export class FakeOriginals implements OriginalsControl {
  readonly reads: OriginalRef[] = [];
  readonly windows: [number, number][] = [];
  readonly pins: boolean[] = [];
  readonly saves: [number, number][] = [];
  onRead: (ref: OriginalRef) => Promise<OriginalRead> = () =>
    Promise.resolve({
      status: "available",
      text: "STORED BYTES",
      truncated: false,
      totalBytes: 12,
      capture: undefined,
      pinned: false,
    });
  onWindow: (offset: number, length: number) => Promise<OriginalWindow> = () =>
    Promise.resolve({ status: "unavailable", capture: undefined });
  pinResult: PinOutcome | undefined;
  saveResult: RetentionSave | undefined;
  retentionState = { revision: 0, days: 7 };
  read(ref: OriginalRef): Promise<OriginalRead> {
    this.reads.push(ref);
    return this.onRead(ref);
  }
  window(_ref: OriginalRef, offset: number, length: number): Promise<OriginalWindow> {
    this.windows.push([offset, length]);
    return this.onWindow(offset, length);
  }
  pin(_ref: OriginalRef, pinned: boolean): Promise<PinOutcome> {
    this.pins.push(pinned);
    return Promise.resolve(this.pinResult ?? (pinned ? "pinned" : "unpinned"));
  }
  retention(): Promise<{ revision: number; days: number }> {
    return Promise.resolve(this.retentionState);
  }
  setRetention(revision: number, days: number): Promise<RetentionSave> {
    this.saves.push([revision, days]);
    return Promise.resolve(this.saveResult ?? { status: "updated", revision: revision + 1, days });
  }
}

const unmounts: (() => Promise<void>)[] = [];
export async function unmountOriginals(): Promise<void> {
  for (const undo of unmounts.splice(0)) await undo();
}

export async function mountOriginals(
  originals: OriginalsControl | undefined,
  options: { readonly columns?: number; readonly shellRows?: boolean } = {},
) {
  const control = { originals } as unknown as RuntimeControl;
  const m = await mountFeature(originalsFeature({ control }), ["transcript", "composer"], {
    columns: options.columns ?? 120,
    shellRows: options.shellRows ?? false,
    before: ({ slots }) => {
      slots.declare("transcript", () => <span>TRANSCRIPT</span>);
      slots.declare("composer", () => <span>COMPOSER</span>);
    },
  });
  unmounts.push(() => m.view.unmount());
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await m.settle();
  };
  const open = async (ref: OriginalRef = REF): Promise<void> => {
    // Not awaited: the action settles when the read does, which a test may hold back.
    void m.actions.run(ORIGINALS_OPEN, originalArgument(ref));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await m.settle();
  };
  const frame = (): string => m.view.frame();
  const flat = (): string => frame().replaceAll(/\s+/gu, " ");
  return { ...m, keys, open, frame, flat };
}
