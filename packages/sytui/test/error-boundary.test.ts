import { describe, expect, it } from "vitest";
import { adaptPublicApp, adaptPublicFailure, adaptPublicPromise } from "../src/error-boundary.ts";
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

  it("adapts synchronous throws from asynchronous facade methods", async () => {
    const source = new Error("private synchronous failure");
    const app = adaptPublicApp({
      ...createApp(),
      start: () => {
        throw source;
      },
      interaction: {
        ...createApp().interaction,
        dispatchAsync: () => {
          throw source;
        },
      },
    });

    await expect(app.start()).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "private synchronous failure",
    });
    await expect(
      app.interaction.dispatchAsync({ type: "key", key: "a", modifiers: [], routeGeneration: "0" }),
    ).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "private synchronous failure",
    });
  });

  it("canonicalizes null promise rejections instead of throwing a null value", async () => {
    await expect(adaptPublicPromise(Promise.reject(null))).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
      redacted: true,
    });
  });

  it("bounds nested aggregate failures and redacts every terminal cause", () => {
    let failure: unknown = new Error("postgresql://user:password@db.example/app");
    for (let index = 0; index < 20; index += 1) {
      failure = new AggregateError([failure], "private aggregate details", {
        cause: "Authorization: Bearer nested-secret",
      });
    }

    const adapted = adaptPublicFailure(failure);
    let current = requireAggregateFailure(adapted);
    for (let depth = 0; depth < 7; depth += 1) {
      expect(current.message).toBe("SyTUI operation failed");
      current = requireAggregateFailure(current.errors[0]);
    }

    expect(current.message).toBe("SyTUI operation failed");
    const terminal: unknown = current.errors[0];
    expect(isSytuiError(terminal)).toBe(true);
    expect(JSON.stringify(terminal)).not.toContain("password");
  });

  it("freezes adapted aggregate members so callers cannot reintroduce host errors", () => {
    const adapted = adaptPublicFailure(
      new AggregateError([new Error("private host failure")], "private aggregate details"),
    );
    const aggregate = requireAggregateFailure(adapted);

    expect(Object.isFrozen(aggregate)).toBe(true);
    expect(Object.isFrozen(aggregate.errors)).toBe(true);
    expect(aggregate.errors[0]).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      redacted: true,
    });
  });

  it("canonicalizes malformed receipts and facade getters", async () => {
    const hostileRun: SytuiRunReceipt = {
      ...runReceipt,
      get close(): SytuiCloseReport {
        throw new Error("private receipt");
      },
    };
    const app = adaptPublicApp({
      ...createApp(),
      run: () => Promise.resolve(hostileRun),
      get snapshot(): SytuiApp<null>["snapshot"] {
        throw new Error("private snapshot");
      },
    });

    await expect(app.run()).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "private receipt",
      redacted: true,
    });
    expect(() => app.snapshot).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_FAILURE", redacted: true }),
    );
  });
});

function requireAggregateFailure(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected an aggregate failure");
  return value;
}
