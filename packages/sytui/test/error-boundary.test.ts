import { describe, expect, it } from "vitest";
import { adaptPublicApp, adaptPublicFailure } from "../src/error-boundary.ts";
import type {
  SytuiApp,
  SytuiCloseReport,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
} from "../src/index.ts";
import { isSytuiError } from "../src/errors.ts";

const closeReport: SytuiCloseReport = {
  finishedAtMs: null,
  issues: [],
  outcome: "closed",
  startedAtMs: null,
  steps: [],
};

const writeReceipt: SytuiWriteReceipt = {
  probeError: null,
  probeReadiness: "not-requested",
};

const stepReceipt: SytuiStepReceipt = {
  events: [],
  input: { error: null, events: [], outcome: "unavailable" },
  output: writeReceipt,
  outcome: "unavailable",
};

const runReceipt: SytuiRunReceipt = {
  close: closeReport,
  error: null,
  framesWritten: 0,
  inputEvents: 0,
  outcome: "unavailable",
  steps: 0,
};

function createApp(): SytuiApp<null> {
  return {
    snapshot: { frameId: null, framesWritten: 0, inputEvents: 0, state: "new" },
    interaction: {
      artifacts: null,
      snapshot: { focusedNodeId: null, terminalFocused: false, viewport: null },
      dispatch: () => {
        throw new Error("test interaction is not used");
      },
      dispatchAsync: () => Promise.reject(new Error("test interaction is not used")),
      dispatchBatchAsync: () => Promise.reject(new Error("test interaction is not used")),
    },
    styleEnvironment: {},
    lastError: null,
    start: () =>
      Promise.resolve({ frameId: null, framesWritten: 0, inputEvents: 0, state: "active" }),
    step: () => Promise.resolve(stepReceipt),
    run: () => Promise.resolve(runReceipt),
    close: () => Promise.resolve(closeReport),
    invalidate: () => Promise.resolve(writeReceipt),
    whenIdle: () => Promise.resolve(),
    dispose: () => Promise.resolve(closeReport),
  };
}

describe("public error boundary", () => {
  it("preserves null failure sentinels in every public receipt", async () => {
    expect(adaptPublicFailure(null)).toBeNull();

    const app = adaptPublicApp(createApp());
    expect(app.lastError).toBeNull();
    expect((await app.run()).error).toBeNull();

    const step = await app.step();
    expect(step.input.error).toBeNull();
    expect(step.output?.probeError).toBeNull();
    expect((await app.invalidate())?.probeError).toBeNull();
  });

  it("bounds non-public failures instead of passing through host errors", async () => {
    const source = new Error("private host failure");
    const adapted = adaptPublicFailure(source);

    expect(adapted).not.toBe(source);
    expect(isSytuiError(adapted)).toBe(true);
    expect(adapted).toMatchObject({ message: "private host failure" });

    const app = adaptPublicApp({
      ...createApp(),
      lastError: source,
      run: () => Promise.resolve({ ...runReceipt, error: source }),
      step: () =>
        Promise.resolve({
          ...stepReceipt,
          input: { ...stepReceipt.input, error: source },
          output: { ...writeReceipt, probeError: source },
        }),
      invalidate: () => Promise.resolve({ ...writeReceipt, probeError: source }),
    });

    expect(isSytuiError(app.lastError)).toBe(true);
    expect(isSytuiError((await app.run()).error)).toBe(true);
    const step = await app.step();
    expect(isSytuiError(step.input.error)).toBe(true);
    expect(isSytuiError(step.output?.probeError)).toBe(true);
    expect(isSytuiError((await app.invalidate())?.probeError)).toBe(true);
  });
});
