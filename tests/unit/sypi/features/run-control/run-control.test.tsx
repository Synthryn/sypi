import { render } from "@synthryn/sytui/testing";
import { describe, expect, it, vi } from "vitest";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { configFrom, type SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import type {
  ControlResult,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig, testSettings } from "../../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss } from "../../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { installFeatures } from "../../../../../apps/sypi/src/features/index.ts";
import { runControlFeature } from "../../../../../apps/sypi/src/features/run-control/index.ts";

const SESSION = "s1";

type Draft<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

class FakeControl implements RuntimeControl {
  readonly sent: string[] = [];
  stops = 0;
  sendResult: ControlResult = { ok: true };
  stopResult: ControlResult = { ok: true };
  send(text: string): Promise<ControlResult> {
    this.sent.push(text);
    return Promise.resolve(this.sendResult);
  }
  stop(): Promise<ControlResult> {
    this.stops += 1;
    return Promise.resolve(this.stopResult);
  }
  shell(): Promise<ControlResult> {
    return Promise.resolve({ ok: false, reason: "not under test" });
  }
  approve(): Promise<ControlResult> {
    return Promise.resolve({ ok: false, reason: "not under test" });
  }
}

function setup(config: SypiConfig = testConfig()) {
  const client = createClientStore({ schedule: () => () => undefined });
  const control = new FakeControl();
  const configStore = createStore(config);
  const { feature, run } = runControlFeature({ client, control, config: configStore });
  let seq = 0;
  const push = (event: Draft<UiEvent>) => {
    client.push({ ...event, sessionId: SESSION, seq: ++seq });
    client.flush();
  };
  push({ type: "session.opened", title: "Work" });
  client.switchSession(SESSION);
  return { client, control, run, feature, push, configStore };
}

/** A promise settled from outside; the app's TS lib predates Promise.withResolvers. */
function deferred(): { promise: Promise<ControlResult>; settle: (result: ControlResult) => void } {
  const gate: { promise?: Promise<ControlResult>; settle?: (result: ControlResult) => void } = {};
  gate.promise = new Promise<ControlResult>((resolve) => (gate.settle = resolve));
  return gate as ReturnType<typeof deferred>;
}

const startRun = (push: ReturnType<typeof setup>["push"]) =>
  push({ type: "run.started", runId: "r1" });
const finish = (push: ReturnType<typeof setup>["push"], status: "done" | "failed" | "cancelled") =>
  push({ type: "run.finished", runId: "r1", status });

describe("send", () => {
  it("submits the active session's draft through the runtime and clears it", async () => {
    const { client, control, run } = setup();
    client.setDraft(SESSION, "hello there");
    expect(await run.handlers["session.send"]()).toEqual({ ok: true });
    expect(control.sent).toEqual(["hello there"]);
    expect(client.get().ui[SESSION]?.draft).toBe("");
  });

  it("keeps the draft when the runtime refuses it", async () => {
    const { client, control, run } = setup();
    control.sendResult = { ok: false, reason: "no provider" };
    client.setDraft(SESSION, "hello");
    expect(await run.handlers["session.send"]()).toEqual({ ok: false, reason: "no provider" });
    expect(client.get().ui[SESSION]?.draft).toBe("hello");
  });

  it("sends nothing for a blank draft", async () => {
    const { client, control, run } = setup();
    client.setDraft(SESSION, "   ");
    expect((await run.handlers["session.send"]())?.ok).toBe(false);
    expect(control.sent).toEqual([]);
  });

  it("keeps text typed while the send is in flight and still clears an untouched draft", async () => {
    const { client, control, run } = setup();
    const gate = deferred();
    control.send = () => gate.promise;
    client.setDraft(SESSION, "first");
    const sending = run.handlers["session.send"]();
    client.setDraft(SESSION, "second, typed meanwhile");
    gate.settle({ ok: true });
    await sending;
    expect(client.get().ui[SESSION]?.draft).toBe("second, typed meanwhile");
    control.send = () => Promise.resolve({ ok: true });
    await run.handlers["session.send"]();
    expect(client.get().ui[SESSION]?.draft).toBe("");
  });

  it("adds no message of its own: the transcript shows the user's message once the runtime reports it", async () => {
    const { client, run, push } = setup();
    client.setDraft(SESSION, "hello");
    await run.handlers["session.send"]();
    expect(Object.keys(client.get().entities.messages)).toEqual([]);
    push({ type: "message.started", messageId: "m1", role: "user" });
    expect(Object.keys(client.get().entities.messages)).toEqual(["m1"]);
  });
});

describe("stop", () => {
  it("keeps an Esc pressed between Enter and the first event, and stops the run when it starts", async () => {
    const { client, control, run, push } = setup();
    const gate = deferred();
    control.send = () => gate.promise;
    client.setDraft(SESSION, "wrong prompt");
    const sending = run.handlers["session.send"]();
    expect(await run.handlers["run.stop"]()).toEqual({ ok: true });
    expect(control.stops).toBe(0);
    gate.settle({ ok: true });
    await sending;
    startRun(push);
    await vi.waitFor(() => expect(control.stops).toBe(1));
  });

  it("shows stopping after the request and stopped only once the runtime reports the cancellation", async () => {
    const { control, run, push } = setup();
    startRun(push);
    expect(run.view().phase).toBe("running");
    expect(await run.handlers["run.stop"]()).toEqual({ ok: true });
    expect(control.stops).toBe(1);
    expect(run.view().phase).toBe("stopping");
    expect(await run.handlers["run.stop"]()).toEqual({ ok: false, reason: "already stopping" });
    expect(control.stops).toBe(1);
    finish(push, "cancelled");
    expect(run.view().phase).toBe("stopped");
  });

  it("lets Esc ask again once a stop has gone unanswered for two seconds", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const { control, run, push } = setup();
    startRun(push);
    await run.handlers["run.stop"]();
    clock.mockReturnValue(2000);
    const again = await run.handlers["run.stop"]();
    clock.mockRestore();
    expect(again).toEqual({ ok: false, reason: "The reply has not stopped yet" });
    expect(control.stops).toBe(2);
  });

  it("does not claim a stop when the run finished by itself first", async () => {
    const { run, push } = setup();
    startRun(push);
    await run.handlers["run.stop"]();
    finish(push, "done");
    expect(run.view().phase).toBe("idle");
  });

  it("says why a refused stop failed and lets Esc try again", async () => {
    const { control, run, push } = setup();
    startRun(push);
    control.stopResult = { ok: false, reason: "stale runtime execution" };
    await run.handlers["run.stop"]();
    expect(run.view()).toMatchObject({ phase: "stopFailed", reason: "stale runtime execution" });
    control.stopResult = { ok: true };
    await run.handlers["run.stop"]();
    expect(control.stops).toBe(2);
    expect(run.view().phase).toBe("stopping");
  });

  it("offers continue on a second Esc or on Enter, and Enter again continues", async () => {
    const { control, run, push } = setup();
    startRun(push);
    await run.handlers["run.stop"]();
    finish(push, "cancelled");
    expect(run.view().continueOffered).toBe(false);
    await run.handlers["run.stop"]();
    expect(run.view().continueOffered).toBe(true);
    expect(control.sent).toEqual([]);
    await run.handlers["session.send"]();
    expect(control.sent).toEqual(["Continue."]);
    expect(run.view().continueOffered).toBe(false);
  });

  it("Enter on an empty composer after a stop offers before it sends", async () => {
    const { control, run, push } = setup();
    startRun(push);
    await run.handlers["run.stop"]();
    finish(push, "cancelled");
    await run.handlers["session.send"]();
    expect(run.view().continueOffered).toBe(true);
    expect(control.sent).toEqual([]);
  });

  it("a new run clears the offer", async () => {
    const { run, push } = setup();
    startRun(push);
    finish(push, "cancelled");
    await run.handlers["run.stop"]();
    push({ type: "run.started", runId: "r2" });
    expect(run.view()).toMatchObject({ phase: "running", continueOffered: false });
  });
});

describe("confirm before stopping", () => {
  const confirming = () => setup(testConfig({ runtime: { confirmInterrupt: true } }));

  it("the first press only asks, the second within three seconds stops, and the ask lapses", async () => {
    vi.useFakeTimers();
    try {
      const { control, run, push } = confirming();
      startRun(push);
      await run.handlers["run.stop"]();
      expect(control.stops).toBe(0);
      expect(run.view().confirming).toBe(true);
      vi.advanceTimersByTime(3001);
      expect(run.view().confirming).toBe(false);
      await run.handlers["run.stop"]();
      expect(control.stops).toBe(0);
      await run.handlers["run.stop"]();
      expect(control.stops).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ask when the setting is off, and an interrupting send never asks", async () => {
    const off = setup();
    startRun(off.push);
    await off.run.handlers["run.stop"]();
    expect(off.control.stops).toBe(1);
    const on = setup(
      testConfig({ runtime: { confirmInterrupt: true }, queue: { sendMode: "interrupt" } }),
    );
    startRun(on.push);
    on.client.setDraft(SESSION, "change of plan");
    void on.run.handlers["session.send"]();
    await Promise.resolve();
    expect(on.control.stops).toBe(1);
  });
});

describe("continue words", () => {
  const withWords = () =>
    setup(testConfig({ runtime: { continueWords: "go, Continue", continueText: "carry on" } }));

  it("a continue word alone after a stop sends the continue message instead", async () => {
    const { client, control, run, push } = withWords();
    startRun(push);
    finish(push, "cancelled");
    client.setDraft(SESSION, "CONTINUE");
    await run.handlers["session.send"]();
    expect(control.sent).toEqual(["carry on"]);
  });

  it("is an ordinary message when the run was not stopped or the text says more", async () => {
    const { client, control, run, push } = withWords();
    client.setDraft(SESSION, "go");
    await run.handlers["session.send"]();
    startRun(push);
    finish(push, "cancelled");
    client.setDraft(SESSION, "go home");
    await run.handlers["session.send"]();
    expect(control.sent).toEqual(["go", "go home"]);
  });
});

describe("stop slot", () => {
  const catalog = buildCatalog(builtinThemes());

  async function mount(harness: ReturnType<typeof setup>) {
    const { client, feature, configStore } = harness;
    const slots = createSlotRegistry();
    const actions = createActionRegistry();
    const app = createAppStore({ themeId: "synthryn", runtime: undefined });
    installFeatures({ slots, client, app, config: configStore, actions }, [feature]);
    const theme = catalog.get("synthryn");
    if (theme === undefined) throw new Error("theme missing");
    return render(
      <SlotsProvider value={slots}>
        <EnvironmentProvider value={{ theme, config: configStore.get(), actions, graphics: false }}>
          <Slot id="stop" />
        </EnvironmentProvider>
      </SlotsProvider>,
      { columns: 60, rows: 4, tailwind: { theme: tailwindThemeCss(theme) } },
    );
  }

  it("draws what the runtime has confirmed, in the user's words", async () => {
    const harness = setup(
      configFrom(
        testSettings({ runControl: { stop: "Press Esc", stopping: "Winding down" } }),
        "/nonexistent-sypi-home",
      ),
    );
    const view = await mount(harness);
    try {
      expect(view.frame()).not.toContain("Press Esc");
      startRun(harness.push);
      await view.user.advanceTime(50);
      expect(view.frame()).toContain("Press Esc");
      await harness.run.handlers["run.stop"]();
      await view.user.advanceTime(50);
      expect(view.frame()).toContain("Winding down");
      expect(view.frame()).not.toContain("Stopped");
      finish(harness.push, "cancelled");
      await view.user.advanceTime(50);
      // The reply's footnote says "Stopped"; this line stays quiet until a continue is offered.
      expect(view.frame()).not.toContain("Winding down");
      expect(view.frame()).not.toContain("Stopped");
    } finally {
      await view.unmount();
    }
  });
});

describe("sending while a run is going", () => {
  const interrupting = () => setup(testConfig({ queue: { sendMode: "interrupt" } }));

  it("queue (the default) sends at once and leaves the run alone", async () => {
    const { client, control, run, push } = setup();
    startRun(push);
    client.setDraft(SESSION, "also this");
    await run.handlers["session.send"]();
    expect(control.stops).toBe(0);
    expect(control.sent).toEqual(["also this"]);
  });

  it("interrupt stops the run first and sends once it has ended", async () => {
    const { client, control, run, push } = interrupting();
    const order: string[] = [];
    control.stop = () => {
      order.push("stop");
      setTimeout(() => finish(push, "cancelled"), 0);
      return Promise.resolve({ ok: true });
    };
    control.send = (text) => {
      order.push(`send ${text}`);
      return Promise.resolve({ ok: true });
    };
    startRun(push);
    client.setDraft(SESSION, "change of plan");
    expect(await run.handlers["session.send"]()).toEqual({ ok: true });
    expect(order).toEqual(["stop", "send change of plan"]);
    expect(client.get().ui[SESSION]?.draft).toBe("");
  });

  it("interrupt waits at most five seconds for a run that never ends, then queues the message", async () => {
    vi.useFakeTimers();
    try {
      const { client, control, run, push } = interrupting();
      startRun(push);
      client.setDraft(SESSION, "change of plan");
      const result = run.handlers["session.send"]();
      await vi.advanceTimersByTimeAsync(4900);
      expect(control.sent).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(await result).toEqual({ ok: true });
      expect(control.stops).toBe(1);
      expect(control.sent).toEqual(["change of plan"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("interrupt keeps the draft and sends nothing when the run cannot be stopped", async () => {
    const { client, control, run, push } = interrupting();
    control.stopResult = { ok: false, reason: "the run does not answer" };
    startRun(push);
    client.setDraft(SESSION, "change of plan");
    expect(await run.handlers["session.send"]()).toEqual({
      ok: false,
      reason: "the run does not answer",
    });
    expect(control.sent).toEqual([]);
    expect(client.get().ui[SESSION]?.draft).toBe("change of plan");
  });

  it("interrupt with nothing running just sends", async () => {
    const { client, control, run } = interrupting();
    client.setDraft(SESSION, "hello");
    await run.handlers["session.send"]();
    expect(control.stops).toBe(0);
    expect(control.sent).toEqual(["hello"]);
  });
});
