import { describe, expect, it } from "vitest";
import { adaptPublicApp, adaptPublicFailure, adaptPublicPromise } from "../src/error-boundary.ts";
import type {
  SytuiApp,
  SytuiCloseReport,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
  SytuiInteractionDispatchResult,
  SytuiInteractionReceipt,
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
  signal: null,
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
    keymap: null,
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
    expect(adapted).toMatchObject({ message: "unexpected application failure" });
    expect(adapted.cause).toBeUndefined();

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
      message: "unexpected application failure",
    });
    await expect(
      app.interaction.dispatchAsync({ type: "key", key: "a", modifiers: [], routeGeneration: "0" }),
    ).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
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
      message: "unexpected application failure",
      redacted: true,
    });
    expect(() => app.snapshot).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_FAILURE", redacted: true }),
    );
  });

  it("projects only documented fields from public receipts", async () => {
    const leaked = "private receipt field";
    const interactionEvent = {
      command: null,
      event: { type: "eof" as const, routeGeneration: "0" },
      handled: false,
      keyboard: null,
      pointer: null,
      route: "ignored" as const,
      targetId: null,
      terminalFocused: false,
      viewport: null,
      leaked,
    };
    const app = adaptPublicApp({
      ...createApp(),
      run: () =>
        Promise.resolve({
          ...runReceipt,
          close: {
            ...closeReport,
            issues: [
              {
                error: null,
                outcome: "failed" as const,
                stage: "session" as const,
                leaked,
              },
            ],
            steps: [{ outcome: "completed" as const, stage: "session" as const, leaked }],
            leaked,
          },
          error: null,
          leaked,
        }),
      step: () =>
        Promise.resolve({
          ...stepReceipt,
          input: { ...stepReceipt.input, leaked },
          output: { ...writeReceipt, leaked },
          events: [interactionEvent],
          leaked,
        }),
      invalidate: () => Promise.resolve({ ...writeReceipt, leaked }),
    });

    const run = await app.run();
    expect(Object.hasOwn(run, "leaked")).toBe(false);
    expect(Object.hasOwn(run.close, "leaked")).toBe(false);
    expect(Object.hasOwn(run.close.issues[0], "leaked")).toBe(false);
    expect(Object.hasOwn(run.close.steps[0], "leaked")).toBe(false);

    const step = await app.step();
    expect(Object.hasOwn(step, "leaked")).toBe(false);
    expect(Object.hasOwn(step.input, "leaked")).toBe(false);
    expect(hasOwnKey(step.output, "leaked")).toBe(false);
    expect(step.events).toHaveLength(1);
    expect(hasOwnKey(step.events.at(0), "leaked")).toBe(false);
    expect(hasOwnKey(await app.invalidate(), "leaked")).toBe(false);
  });

  it("shares one aggregate traversal budget across nested branches", () => {
    expect(countAggregateNodes(adaptPublicFailure(buildAggregateTree(4)))).toBeLessThanOrEqual(128);
  });

  it("fails closed when a receipt field contains a host object", async () => {
    const privateFailure = new Error("private receipt secret");
    const hostileRun = { ...runReceipt };
    Object.defineProperty(hostileRun, "framesWritten", { value: privateFailure });
    const hostileInput = { ...stepReceipt.input };
    Object.defineProperty(hostileInput, "events", { value: [privateFailure] });
    const hostileStep = { ...stepReceipt, input: hostileInput };
    const hostileWrite = { ...writeReceipt };
    Object.defineProperty(hostileWrite, "probeReadiness", { value: privateFailure });
    const app = adaptPublicApp({
      ...createApp(),
      run: () => Promise.resolve(hostileRun),
      step: () => Promise.resolve(hostileStep),
      invalidate: () => Promise.resolve(hostileWrite),
    });

    for (const operation of [app.run(), app.step(), app.invalidate()]) {
      await expect(operation).rejects.toMatchObject({
        code: "SYTUI_APP_FAILURE",
        message: "unexpected application failure",
        redacted: true,
      });
    }
  });

  it("canonicalizes successful interaction dispatch receipts", async () => {
    const event = { type: "eof" as const, routeGeneration: "0" };
    const pointer = {
      phase: "press" as const,
      column: 4,
      row: 2,
      deltaColumn: 0,
      deltaRow: 0,
      modifiers: ["control"] as const,
    };
    const command = {
      commandId: "activate",
      actionId: null,
      inputRoute: "pointer" as const,
      targetId: null,
      arguments: {},
      gesture: "activate" as const,
      button: "primary" as const,
      pointer,
    };
    const value = {
      command,
      event,
      handled: true,
      keyboard: null,
      pointer: null,
      route: "pointer" as const,
      targetId: null,
      terminalFocused: false,
      viewport: null,
      privateField: new Error("private interaction secret"),
    };
    const app = adaptPublicApp({
      ...createApp(),
      interaction: {
        ...createApp().interaction,
        snapshot: { focusedNodeId: null, terminalFocused: false, viewport: null },
        dispatch: () => ({ ok: true as const, value }),
        dispatchAsync: () => Promise.resolve({ ok: true as const, value }),
        dispatchBatchAsync: () => Promise.resolve([{ ok: true as const, value }]),
      },
    });

    expect(
      Object.hasOwn(requireDispatchValue(app.interaction.dispatch(event)), "privateField"),
    ).toBe(false);
    expect(
      Object.hasOwn(
        requireDispatchValue(await app.interaction.dispatchAsync(event)),
        "privateField",
      ),
    ).toBe(false);
    expect(
      Object.hasOwn(
        requireDispatchValue((await app.interaction.dispatchBatchAsync([event]))[0]),
        "privateField",
      ),
    ).toBe(false);
    expect(requireDispatchValue(app.interaction.dispatch(event)).command?.pointer).toEqual(pointer);
    expect(
      requireDispatchValue(await app.interaction.dispatchAsync(event)).command?.pointer,
    ).toEqual(pointer);
    expect(
      requireDispatchValue((await app.interaction.dispatchBatchAsync([event]))[0]).command?.pointer,
    ).toEqual(pointer);
  });

  it("emits one omission sentinel for a bounded aggregate tree", () => {
    const adapted = adaptPublicFailure(
      new AggregateError(
        Array.from({ length: 1_000 }, () => new Error("private aggregate secret")),
        "private aggregate",
      ),
    );
    const aggregate = requireAggregateFailure(adapted);
    const omissions = aggregate.errors.filter(isAggregateOmission);
    expect(omissions).toHaveLength(1);
    expect(aggregate.errors).toHaveLength(17);
  });
});

function requireAggregateFailure(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected an aggregate failure");
  return value;
}

function requireDispatchValue(result: SytuiInteractionDispatchResult): SytuiInteractionReceipt {
  if (!result.ok) throw new Error("expected a successful interaction result");
  return result.value;
}

function isAggregateOmission(value: unknown): boolean {
  return isSytuiError(value) && value.message.startsWith("additional aggregate failures omitted");
}

function buildAggregateTree(depth: number): AggregateError {
  const members =
    depth === 0
      ? [new Error("private host failure")]
      : Array.from({ length: 16 }, () => buildAggregateTree(depth - 1));
  return new AggregateError(members, "private aggregate details");
}

function countAggregateNodes(value: unknown): number {
  if (!(value instanceof AggregateError)) return 0;
  let count = 1;
  for (const member of Array.from<unknown>(value.errors)) count += countAggregateNodes(member);
  return count;
}

function hasOwnKey(value: object | null | undefined, key: string): boolean {
  return Object.hasOwn(value ?? {}, key);
}
