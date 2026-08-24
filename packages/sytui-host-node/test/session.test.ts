import { describe, expect, it } from "vitest";

import {
  InputParser,
  ModeLeaseManager,
  SerializedWriter,
  TerminalSession,
  type ModeController,
  type ModeLeaseRequest,
  type ModePriorState,
  type ModeLeaseToken,
  type TerminalMode,
  type WriterSink,
  type WriterWriteResult,
} from "../src/index.ts";

interface SessionHarness {
  readonly session: TerminalSession;
  readonly modeCalls: string[];
  readonly writeOffsets: number[];
}

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
  reject(reason: unknown): void;
}

function deferred<Value>(): Deferred<Value> {
  let resolvePromise: ((value: Value) => void) | undefined;
  let rejectPromise: ((reason: unknown) => void) | undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve(value) {
      if (resolvePromise === undefined) throw new Error("missing deferred resolver");
      resolvePromise(value);
    },
    reject(reason) {
      if (rejectPromise === undefined) throw new Error("missing deferred rejecter");
      rejectPromise(reason);
    },
  };
}

async function settleMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function modeCall(mode: TerminalMode, enabled: boolean): string {
  return `${mode}:${enabled ? "enabled" : "disabled"}`;
}

function createSession(
  plan: readonly WriterWriteResult[] = [],
  initialModes: readonly TerminalMode[] = [],
): SessionHarness {
  const modeCalls: string[] = [];
  const writeOffsets: number[] = [];
  let writeIndex = 0;
  const controller: ModeController = {
    read: (_mode: TerminalMode): ModePriorState => "disabled",
    set(mode, enabled) {
      modeCalls.push(`${mode}:${enabled ? "enabled" : "disabled"}`);
    },
  };
  const sink: WriterSink = {
    write(bytes, offset) {
      writeOffsets.push(offset);
      const result = plan[writeIndex];
      writeIndex += 1;
      return result ?? { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
  };
  const session = new TerminalSession({
    parser: new InputParser(),
    writer: new SerializedWriter(sink),
    modes: new ModeLeaseManager(controller),
    surfaceId: "app",
    surfaceKind: "fullscreen",
    initialModes,
  });
  return { session, modeCalls, writeOffsets };
}

function output(
  transactionId: string,
  targetFrameId: string,
  completeFrame: boolean,
): {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly bytes: Uint8Array;
  readonly completeFrame: boolean;
} {
  return {
    transactionId,
    targetFrameId,
    bytes: Uint8Array.from([1, 2, 3]),
    completeFrame,
  };
}

class FailingTokenReleaseManager extends ModeLeaseManager {
  #failed = false;

  override async acquire(mode: TerminalMode, request: ModeLeaseRequest): Promise<ModeLeaseToken> {
    const token = await super.acquire(mode, request);
    return Object.freeze({
      ...token,
      release: async () => {
        if (!this.#failed) {
          this.#failed = true;
          throw new Error("injected token release failure");
        }
        return token.release();
      },
    });
  }
}

describe("SyTUI terminal session", () => {
  it("shares concurrent open callers while mode acquisition is pending", async () => {
    const priorState = deferred<ModePriorState>();
    const modes = new ModeLeaseManager({
      read: () => priorState.promise,
      set: () => undefined,
    });
    const session = new TerminalSession({
      parser: new InputParser(),
      writer: new SerializedWriter({
        write(bytes, offset) {
          return { status: "accepted" as const, acceptedBytes: bytes.byteLength - offset };
        },
      }),
      modes,
      initialModes: ["raw"],
    });

    const first = session.open();
    const second = session.open();
    expect(second).toBe(first);
    priorState.resolve("disabled");

    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(session.snapshot.state).toBe("active");
    await session.close();
  });

  it("opens one owner and restores initial modes in reverse order", async () => {
    const harness = createSession([], ["raw", "cursor"]);
    const opened = await harness.session.open();

    expect(opened.state).toBe("active");
    const report = await harness.session.close();
    expect(report.errors).toEqual([]);
    expect(harness.modeCalls).toEqual([
      "raw:enabled",
      "cursor:enabled",
      "cursor:disabled",
      "raw:disabled",
    ]);
    await expect(harness.session.close()).resolves.toBe(report);
  });

  it("returns bounded parser remainder metadata through the session", async () => {
    const session = new TerminalSession({
      parser: new InputParser({ limits: { maxInputBytes: 2 } }),
      writer: new SerializedWriter({
        write(bytes, offset) {
          return { status: "accepted" as const, acceptedBytes: bytes.byteLength - offset };
        },
      }),
    });
    await session.open();

    const result = session.feedInput(new TextEncoder().encode("abc"), { atMs: 1 });
    expect(result.acceptedByteOffset).toBe(2);
    expect(result.remainder).toEqual(Uint8Array.of(99));
    expect(result.events).toBe(result);
    await session.close();
  });

  it("forwards native IME commits through the configured parser", async () => {
    const harness = createSession();
    await harness.session.open();

    expect(harness.session.compositionEnd("再入力", 3, 1)).toEqual([
      {
        type: "text",
        text: "再入力",
        composition: "end",
        compositionCursor: 3,
        routeGeneration: "0",
      },
    ]);

    await harness.session.close();
  });

  it("forwards bounded native IME phases through the configured parser", async () => {
    const harness = createSession();
    await harness.session.open();

    expect(
      harness.session.compositionStart(
        "かな",
        { cursor: 2, selectionStart: 1, selectionEnd: 2 },
        1,
      ),
    ).toMatchObject([
      {
        type: "text",
        text: "かな",
        composition: "start",
        preedit: "かな",
        compositionCursor: 2,
        selectionStart: 1,
        selectionEnd: 2,
      },
    ]);
    expect(harness.session.compositionUpdate("漢字", 2, 2)).toMatchObject([
      { type: "text", text: "漢字", composition: "update", compositionCursor: 2 },
    ]);
    expect(harness.session.compositionCancel(3)).toMatchObject([
      { type: "text", text: "", composition: "cancel", compositionCursor: 0 },
    ]);

    await harness.session.close();
  });

  it("does not publish a rejected route transition", async () => {
    const harness = createSession();
    await harness.session.open();
    expect(harness.session.feedInput("seed", { atMs: 10 })).toMatchObject([
      { type: "text", text: "seed", routeGeneration: "0" },
    ]);

    expect(harness.session.beginRoute("next", { atMs: 9 })).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_INVALID_TIMESTAMP" },
    ]);
    expect(harness.session.snapshot.routeGeneration).toBe("0");
    expect(harness.session.feedInput("ready", { atMs: 11 })).toMatchObject([
      { type: "text", text: "ready", routeGeneration: "0" },
    ]);

    await harness.session.close();
  });

  it("does not invalidate the baseline for a rejected window-change signal", async () => {
    const harness = createSession();
    await harness.session.open();
    await expect(harness.session.send(output("tx-1", "frame-1", true))).resolves.toMatchObject({
      outcome: "completed",
      baselineFrameId: "frame-1",
      recoveryState: "none",
    });

    expect(harness.session.signal("window-change", -1)).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_INVALID_TIMESTAMP" },
    ]);
    expect(harness.session.snapshot).toMatchObject({
      baselineFrameId: "frame-1",
      recoveryState: "none",
    });

    await harness.session.close();
  });

  it("continues mode restoration when one token release rejects", async () => {
    const modeCalls: string[] = [];
    const modes = new FailingTokenReleaseManager({
      read: () => "disabled" as const,
      set(mode, enabled) {
        modeCalls.push(modeCall(mode, enabled));
      },
    });
    const session = new TerminalSession({
      parser: new InputParser(),
      writer: new SerializedWriter({
        write(bytes, offset) {
          return { status: "accepted" as const, acceptedBytes: bytes.byteLength - offset };
        },
      }),
      modes,
      initialModes: ["raw", "mouse", "bracketed-paste"],
    });
    await session.open();

    const first = session.close();
    const second = session.close();
    expect(second).toBe(first);

    const report = await first;
    expect(report).toMatchObject({
      state: "closed",
      errors: [{ code: "SYTUI_SESSION_RESTORE_FAILURE" }],
    });
    expect(modeCalls).toEqual([
      "raw:enabled",
      "mouse:enabled",
      "bracketed-paste:enabled",
      "mouse:disabled",
      "raw:disabled",
      "bracketed-paste:disabled",
    ]);
    expect(modes.snapshot.leases).toEqual([]);
    expect(session.snapshot.state).toBe("closed");
    await expect(session.close()).resolves.toBe(report);
  });

  it("fails an opening session closed while a mode acquisition is pending", async () => {
    const read = deferred<ModePriorState>();
    const modeCalls: string[] = [];
    const modes = new ModeLeaseManager({
      read: () => read.promise,
      set(mode, enabled) {
        modeCalls.push(modeCall(mode, enabled));
      },
    });
    const session = new TerminalSession({
      parser: new InputParser(),
      writer: new SerializedWriter({
        write(bytes, offset) {
          return { status: "accepted" as const, acceptedBytes: bytes.byteLength - offset };
        },
      }),
      modes,
      initialModes: ["raw"],
    });

    const opening = session.open();
    const closing = session.close();
    read.resolve("disabled");

    await expect(closing).resolves.toMatchObject({ state: "closed", errors: [] });
    await expect(opening).rejects.toMatchObject({ code: "SYTUI_SESSION_CLOSED" });
    expect(session.snapshot.state).toBe("closed");
    expect(modeCalls).toEqual(["raw:enabled", "raw:disabled"]);
  });

  it("advances the baseline only after a complete accepted frame", async () => {
    const harness = createSession();
    await harness.session.open();

    await expect(harness.session.send(output("tx-1", "frame-1", true))).resolves.toMatchObject({
      outcome: "completed",
      baselineFrameId: "frame-1",
      recoveryState: "none",
    });
    harness.session.resize(80, 24, 1);
    expect(harness.session.snapshot.recoveryState).toBe("full-frame-required");
    await expect(harness.session.send(output("tx-2", "frame-2", false))).rejects.toThrow(
      "SYTUI_SESSION_RECOVERY_REQUIRED",
    );
    await expect(harness.session.send(output("tx-3", "frame-3", true))).resolves.toMatchObject({
      outcome: "completed",
      baselineFrameId: "frame-3",
    });
  });

  it("keeps suspension state when an in-flight send resolves late", async () => {
    const pending = deferred<WriterWriteResult>();
    const session = new TerminalSession({
      parser: new InputParser(),
      writer: new SerializedWriter({
        write() {
          return pending.promise;
        },
      }),
      modes: new ModeLeaseManager({
        read: () => "disabled" as const,
        set: () => undefined,
      }),
    });
    await session.open();

    const sending = session.send(output("late", "stale-frame", true));
    await Promise.resolve();
    const suspending = session.suspend();
    pending.resolve({ status: "accepted", acceptedBytes: 3 });

    const [receipt] = await Promise.all([sending, suspending]);
    expect(receipt).toMatchObject({
      outcome: "completed",
      baselineFrameId: null,
      recoveryState: "full-frame-required",
      state: "suspended",
    });
    expect(session.snapshot).toMatchObject({
      state: "suspended",
      baselineFrameId: null,
      recoveryState: "full-frame-required",
    });
  });

  it("fails closed when an in-flight write rejects during suspend", async () => {
    const pending = deferred<WriterWriteResult>();
    const session = new TerminalSession({
      parser: new InputParser(),
      writer: new SerializedWriter({
        write() {
          return pending.promise;
        },
      }),
      modes: new ModeLeaseManager({
        read: () => "disabled" as const,
        set: () => undefined,
      }),
    });
    await session.open();

    const sending = session.send(output("late-failure", "stale-frame", true));
    await Promise.resolve();
    const suspending = session.suspend();
    pending.reject(new Error("sink rejected"));

    const [receipt] = await Promise.all([sending, suspending]);
    expect(receipt).toMatchObject({
      outcome: "failed",
      baselineFrameId: null,
      recoveryState: "full-frame-required",
      state: "failed",
      writer: { error: { code: "SYTUI_WRITER_SINK_FAILURE" } },
    });
    expect(session.snapshot).toMatchObject({
      state: "failed",
      baselineFrameId: null,
      recoveryState: "full-frame-required",
      writer: { state: "suspended" },
    });
    await expect(session.resume()).rejects.toMatchObject({
      code: "SYTUI_SESSION_INVALID_STATE",
    });
    await expect(session.close()).resolves.toMatchObject({
      state: "closed",
      writer: { state: "closed" },
    });
  });

  it("settles queued sends when an active write rejects during suspend", async () => {
    const pending = deferred<WriterWriteResult>();
    const session = new TerminalSession({
      parser: new InputParser(),
      writer: new SerializedWriter({
        write() {
          return pending.promise;
        },
      }),
      modes: new ModeLeaseManager({
        read: () => "disabled" as const,
        set: () => undefined,
      }),
    });
    await session.open();

    const active = session.send(output("active", "active-frame", true));
    await settleMicrotasks();
    const queued = [
      session.send(output("queued-1", "queued-frame-1", true)),
      session.send(output("queued-2", "queued-frame-2", true)),
    ];
    const suspending = session.suspend();
    pending.reject(new Error("sink rejected"));

    const receipts = await Promise.all([active, ...queued, suspending]);
    expect(receipts.slice(0, 3)).toHaveLength(3);
    for (const receipt of receipts.slice(0, 3)) {
      expect(receipt).toMatchObject({
        outcome: "failed",
        baselineFrameId: null,
        recoveryState: "full-frame-required",
        state: "failed",
        writer: {
          outcome: "failed",
          writerState: "suspended",
          error: { code: "SYTUI_WRITER_SINK_FAILURE" },
        },
      });
    }
    expect(session.snapshot).toMatchObject({
      state: "failed",
      baselineFrameId: null,
      recoveryState: "full-frame-required",
      writer: {
        state: "suspended",
        queuedTransactions: 0,
        queuedBytes: 0,
        activeTransactionId: null,
      },
    });
  });

  it("recovers from uncertain output only with a complete frame", async () => {
    const harness = createSession([
      { status: "uncertain", acceptedBytes: 1 },
      { status: "accepted", acceptedBytes: 3 },
    ]);
    await harness.session.open();

    await expect(harness.session.send(output("tx-1", "frame-1", true))).resolves.toMatchObject({
      outcome: "desynchronized",
      baselineFrameId: null,
      recoveryState: "full-frame-required",
      state: "desynchronized",
    });
    await expect(harness.session.send(output("tx-2", "frame-2", false))).rejects.toThrow(
      "SYTUI_SESSION_RECOVERY_REQUIRED",
    );
    await expect(harness.session.send(output("tx-3", "frame-3", true))).resolves.toMatchObject({
      outcome: "completed",
      baselineFrameId: "frame-3",
      state: "active",
    });
    expect(harness.writeOffsets).toEqual([0, 0]);
  });

  it("restores modes during suspend and reacquires them on resume", async () => {
    const harness = createSession([], ["mouse"]);
    await harness.session.open();

    await expect(harness.session.suspend()).resolves.toMatchObject({ errors: [] });
    expect(harness.session.snapshot.state).toBe("suspended");
    await expect(harness.session.resume()).resolves.toMatchObject({ errors: [] });
    expect(harness.session.snapshot.state).toBe("active");
    expect(harness.modeCalls).toEqual(["mouse:enabled", "mouse:disabled", "mouse:enabled"]);
  });

  it("closes safely after a caught failure and reports the failure", async () => {
    const harness = createSession([], ["raw"]);
    await harness.session.open();

    const report = await harness.session.fail(new Error("render failed"));

    expect(report.state).toBe("closed");
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({ code: "SYTUI_SESSION_WRITE_FAILURE" });
    expect(harness.modeCalls).toEqual(["raw:enabled", "raw:disabled"]);
  });

  it("does not reopen a closed session when a late failure is reported", async () => {
    const harness = createSession();
    await harness.session.open();
    const close = await harness.session.close();

    const late = await harness.session.fail(new Error("late render failed"));

    expect(harness.session.snapshot.state).toBe("closed");
    expect(close.errors).toEqual([]);
    expect(late.errors).toHaveLength(1);
    expect(late.errors[0]).toMatchObject({ code: "SYTUI_SESSION_WRITE_FAILURE" });
    await expect(harness.session.close()).resolves.toBe(close);
  });

  it("rejects stale route output before it reaches the writer", async () => {
    const harness = createSession();
    await harness.session.open();
    harness.session.beginRoute("next", { atMs: 1 });

    await expect(
      harness.session.send({ ...output("stale", "frame-stale", true), routeGeneration: "old" }),
    ).rejects.toThrow("SYTUI_SESSION_ROUTE_MISMATCH");
    expect(harness.writeOffsets).toEqual([]);
  });

  it("rejects malformed direct output with a typed session failure", async () => {
    const harness = createSession();
    await harness.session.open();

    const malformed = {
      bytes: Uint8Array.of(1),
      completeFrame: true,
      targetFrameId: "frame",
      transactionId: "transaction",
    };
    Reflect.set(malformed, "bytes", "not bytes");
    await expect(harness.session.send(malformed)).rejects.toMatchObject({
      code: "SYTUI_SESSION_WRITE_FAILURE",
      received: "malformed output payload",
    });
    expect(harness.writeOffsets).toEqual([]);
    await harness.session.close();
  });
});
