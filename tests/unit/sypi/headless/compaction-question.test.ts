import { expect, it } from "vitest";
import { onCompactionQuestion } from "../../../../apps/sypi/src/headless/compaction.ts";
import type { ContextView } from "../../../../apps/sypi/src/runtime/control.ts";

const view = (planId?: string): ContextView => ({
  phase: planId === undefined ? "ready" : "awaiting-consent",
  ratio: null,
  reason: "",
  requestId: "request",
  summary: undefined,
  replaced: undefined,
  ...(planId === undefined ? {} : { planId }),
});

const settled = () => new Promise((resolve) => setImmediate(resolve));

it("sees a question asked while an older state is still being read, and answers it once", async () => {
  const reads: ((state: ContextView) => void)[] = [];
  const answered: (string | undefined)[] = [];
  let listener: (() => void) | undefined;
  const stop = onCompactionQuestion(
    {
      context: () => new Promise((resolve) => reads.push(resolve)),
      onContextChanged: (told) => {
        listener = told;
        return () => undefined;
      },
    },
    async (asked) => void answered.push(asked.planId),
  );
  listener?.();
  listener?.(); // the question, told while the read before it is under way
  reads.shift()?.(view());
  await settled();
  reads.shift()?.(view("plan-1"));
  await settled();
  expect(answered).toEqual(["plan-1"]);
  listener?.(); // the runtime has not moved on from the answered question yet
  reads.shift()?.(view("plan-1"));
  await settled();
  expect(answered).toEqual(["plan-1"]);
  listener?.();
  reads.shift()?.(view("plan-2"));
  await settled();
  expect(answered).toEqual(["plan-1", "plan-2"]);
  stop();
});
