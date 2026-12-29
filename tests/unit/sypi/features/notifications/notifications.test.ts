import { describe, expect, it } from "vitest";
import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  ntfyRequest,
  terminalChannel,
} from "../../../../../apps/sypi/src/features/notifications/channels.ts";
import {
  createNotifier,
  inQuietHours,
  type Notice,
} from "../../../../../apps/sypi/src/features/notifications/notifier.ts";
import { announcePaneExit } from "../../../../../apps/sypi/src/features/notifications/pane-exits.ts";
import { watchEvents } from "../../../../../apps/sypi/src/features/notifications/watch.ts";

type Draft = UiEvent extends infer E
  ? E extends UiEvent
    ? Omit<E, "seq" | "sessionId">
    : never
  : never;
type Values = Record<string, Record<string, unknown>>;
const NOTICE: Notice = {
  event: "runFinished",
  title: "SyPi: run finished",
  body: "The agent is done.",
};

function rig(settings: Values, options: { remote?: boolean; at?: Date } = {}) {
  const config = createStore<SypiConfig>(testConfig(settings));
  const calls: string[] = [];
  const channel = (name: string) => () => void calls.push(name);
  const send = createNotifier({
    config,
    channels: {
      terminal: channel("terminal"),
      native: channel("native"),
      ntfy: channel("ntfy"),
      bell: channel("bell"),
    },
    remote: () => options.remote === true,
    now: () => options.at ?? new Date(2026, 10, 22, 12, 0),
  });
  return { send, calls, config };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("notification routing", () => {
  it("uses only the channels the settings turn on", async () => {
    const { send, calls } = rig({ notifications: { channelTerminal: false } });
    expect(send(NOTICE)).toEqual(["native"]);
    await settle();
    expect(calls).toEqual(["native"]);
  });

  it("ntfy is off by default and used once enabled", () => {
    expect(rig({}).send(NOTICE)).not.toContain("ntfy");
    expect(rig({ notifications: { channelNtfy: true } }).send(NOTICE)).toContain("ntfy");
  });

  it("a switched-off event, or the master switch, sends nothing", () => {
    expect(rig({ notifications: { onRunFinished: false } }).send(NOTICE)).toEqual([]);
    expect(rig({ notifications: { enabled: false } }).send(NOTICE)).toEqual([]);
  });

  it("over SSH the desktop channel stays off but the terminal one is used", () => {
    expect(rig({}, { remote: true }).send(NOTICE)).toEqual(["terminal"]);
  });

  it("holds notifications in quiet hours, including overnight windows", () => {
    const quiet = { quietEnabled: true, quietFrom: "22:00", quietTo: "07:00" };
    expect(
      rig({ notifications: quiet }, { at: new Date(2026, 10, 22, 23, 30) }).send(NOTICE),
    ).toEqual([]);
    expect(
      rig({ notifications: quiet }, { at: new Date(2026, 10, 22, 6, 59) }).send(NOTICE),
    ).toEqual([]);
    expect(
      rig({ notifications: quiet }, { at: new Date(2026, 10, 22, 7, 0) }).send(NOTICE),
    ).not.toEqual([]);
    expect(inQuietHours(new Date(2026, 10, 22, 12, 0), "09:00", "17:00")).toBe(true);
    expect(inQuietHours(new Date(2026, 10, 22, 12, 0), "09:00", "09:00")).toBe(false);
  });

  it("a failing channel does not break the others", async () => {
    const config = createStore<SypiConfig>(testConfig());
    const calls: string[] = [];
    const send = createNotifier({
      config,
      remote: () => false,
      channels: {
        terminal: () => Promise.reject(new Error("no terminal")),
        native: () => void calls.push("native"),
        ntfy: undefined,
        bell: undefined,
      },
    });
    send(NOTICE);
    await settle();
    expect(calls).toEqual(["native"]);
  });
});

describe("assertive events", () => {
  it("one popup per event: the system channel only when the terminal raised none", async () => {
    const run = async (raised: boolean) => {
      const calls: string[] = [];
      createNotifier({
        config: createStore<SypiConfig>(testConfig()),
        remote: () => false,
        channels: {
          terminal: () => raised,
          native: () => void calls.push("native"),
          ntfy: undefined,
          bell: undefined,
        },
      })(NOTICE);
      await settle();
      return calls;
    };
    expect(await run(true)).toEqual([]);
    expect(await run(false)).toEqual(["native"]);
  });

  it("the bell is opt-in and rings only for events that need the person", async () => {
    expect(rig({}).send(NOTICE)).not.toContain("bell");
    const on = { notifications: { channelBell: true } };
    expect(rig(on).send(NOTICE)).toContain("bell");
    expect(rig(on).send({ ...NOTICE, event: "jobFinished" })).not.toContain("bell");
  });

  it("announces an approval through a focused terminal only when asked to", async () => {
    const focusedSend = async (whileFocused: boolean, event: Notice["event"]) => {
      const sent: unknown[] = [];
      createNotifier({
        config: createStore<SypiConfig>(testConfig({ notifications: { whileFocused } })),
        remote: () => true,
        channels: {
          terminal: terminalChannel(() => (request) => {
            sent.push("always" in request ? request.always : undefined);
            return Promise.resolve({ emitted: true } as never);
          }),
          native: undefined,
          ntfy: undefined,
          bell: undefined,
        },
      })({ ...NOTICE, event });
      await settle();
      return sent;
    };
    expect(await focusedSend(true, "approval")).toEqual([true]);
    expect(await focusedSend(false, "approval")).toEqual([undefined]);
    expect(await focusedSend(true, "jobFinished")).toEqual([undefined]);
  });
});

describe("ntfy request", () => {
  const settings = testConfig({
    notifications: { ntfyUrl: "https://ntfy.example.com/my-topic", ntfyPriority: "high" },
  }).notifications.ntfy;

  it("posts the notice text to the server with the topic, and the token only as a header", () => {
    const request = ntfyRequest(NOTICE, settings, "tk_secret");
    expect(request?.url).toBe("https://ntfy.example.com");
    expect(request?.init.headers["authorization"]).toBe("Bearer tk_secret");
    expect(JSON.parse(request?.init.body ?? "")).toEqual({
      topic: "my-topic",
      title: NOTICE.title,
      message: NOTICE.body,
      priority: 4,
    });
    expect(request?.init.body).not.toContain("tk_secret");
  });

  it("sends no authorization without a token, and nothing without a topic URL", () => {
    expect(ntfyRequest(NOTICE, settings, undefined)?.init.headers).not.toHaveProperty(
      "authorization",
    );
    expect(ntfyRequest(NOTICE, { ...settings, url: "" }, "tk")).toBeUndefined();
  });
});

function watched(settings: Values = {}) {
  let clock = 0;
  const config = createStore<SypiConfig>(testConfig(settings));
  const client = createClientStore({ schedule: () => () => undefined });
  const app = createAppStore({ themeId: "x", runtime: undefined });
  const sent: Notice[] = [];
  watchEvents({ client, app, config, send: (n) => void sent.push(n), now: () => clock });
  let seq = 0;
  const emit = (...events: Draft[]) => {
    client.push(...events.map((e) => ({ ...e, sessionId: "s", seq: ++seq })));
    client.flush();
  };
  emit({ type: "session.opened", title: "t" });
  // The window shows the session, as the adapter makes the first session it hears of the shown one.
  client.switchSession("s");
  return { sent, emit, app, client, advance: (ms: number) => void (clock += ms) };
}

const ask = (askId: string, origin?: { id: string; origin: string }): Draft => ({
  type: "ask.requested",
  askId,
  callId: "c",
  mode: "text",
  question: "Which database holds the secret?",
  options: [],
  recommended: [],
  deadline: null,
  ...(origin === undefined ? {} : { origin }),
});

describe("what triggers a notice", () => {
  const PAUSE = { key: "k", provider: "p", accountId: "a" } as unknown as SubscriptionPauseView;

  it("a run that finishes after the minimum duration notifies; a short one does not", () => {
    const long = watched();
    long.emit({ type: "run.started", runId: "r1" });
    long.advance(20_000);
    long.emit({ type: "run.finished", runId: "r1", status: "done" });
    expect(long.sent.map((n) => n.event)).toEqual(["runFinished"]);

    const short = watched();
    short.emit({ type: "run.started", runId: "r1" });
    short.advance(2_000);
    short.emit({ type: "run.finished", runId: "r1", status: "done" });
    expect(short.sent).toEqual([]);
  });

  it("a failed run notifies at once; a cancelled one does not", () => {
    const { sent, emit } = watched();
    emit({ type: "run.started", runId: "r1" });
    emit({ type: "run.finished", runId: "r1", status: "failed" });
    emit({ type: "run.started", runId: "r2" });
    emit({ type: "run.finished", runId: "r2", status: "cancelled" });
    expect(sent.map((n) => n.event)).toEqual(["error"]);
  });

  it("an approval request notifies once, with the configured text", () => {
    const { sent, emit } = watched({
      notifications: { textApprovalTitle: "Needs you" },
    });
    emit({ type: "approval.requested", approvalId: "a1", prompt: "rm -rf /" });
    emit({ type: "approval.resolved", approvalId: "a1", approved: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe("Needs you");
    expect(JSON.stringify(sent)).not.toContain("rm -rf");
  });

  it("a question from the agent notifies once, unless its switch is off or a package asked", () => {
    const { sent, emit } = watched();
    emit(ask("q1"));
    emit({ type: "ask.resolved", askId: "q1" });
    emit(ask("q2", { id: "p", origin: "package" }));
    expect(sent.map((n) => [n.event, n.title])).toEqual([["question", "SyPi: question for you"]]);
    expect(JSON.stringify(sent)).not.toContain("database");
    expect(
      rig({ notifications: { onQuestion: false } }).send({
        event: "question",
        title: "SyPi: question for you",
        body: "x",
      }),
    ).toEqual([]);
  });

  it("a background job that ends notifies once, by how it ended and never with its command", () => {
    const { sent, emit } = watched({ notifications: { textJobFinishedBody: "Job {state}." } });
    const job = {
      callId: "c",
      label: "rm -rf build; curl secret.example",
      startedAt: 1,
      signal: null,
      outputBytes: 0,
      tail: "",
    };
    emit({
      type: "job.updated",
      job: { ...job, id: "j1", status: "running", endedAt: null, exitCode: null },
    });
    expect(sent).toEqual([]);
    emit({
      type: "job.updated",
      job: { ...job, id: "j1", status: "exited", endedAt: 5, exitCode: 0 },
    });
    emit({
      type: "job.updated",
      job: { ...job, id: "j2", status: "exited", endedAt: 5, exitCode: 2 },
    });
    emit({
      type: "job.updated",
      job: { ...job, id: "j3", status: "cancelled", endedAt: 5, exitCode: null },
    });
    expect(sent.map((n) => [n.event, n.title, n.body])).toEqual([
      ["jobFinished", "SyPi: background job finished", "Job finished."],
      ["jobFinished", "SyPi: background job failed", "Job failed."],
    ]);
    expect(JSON.stringify(sent)).not.toContain("rm -rf");
  });

  it("a job that ended before the window looked is news only when no window was told of it", () => {
    const { sent, client } = watched();
    const job = {
      sessionId: "other",
      callId: "c",
      label: "lint",
      startedAt: 1,
      endedAt: 5,
      signal: null,
      outputBytes: 0,
      tail: "",
      status: "exited" as const,
      exitCode: 0,
    };
    client.setJobs([
      { ...job, id: "old" },
      { ...job, id: "fresh", unseen: true },
    ]);
    expect(sent.map((n) => n.event)).toEqual(["jobFinished"]);
    client.setJobs([{ ...job, id: "fresh", unseen: true }]);
    expect(sent).toHaveLength(1);
  });

  it("the jobFinished switch silences a job's notice", () => {
    const config = rig({ notifications: { onJobFinished: false } });
    expect(
      config.send({ event: "jobFinished", title: "SyPi: background job finished", body: "x" }),
    ).toEqual([]);
  });

  it("a plan reaching review notifies once; planning and approval do not", () => {
    const { sent, app } = watched();
    for (const phase of ["planning", "review", "review", "approved", undefined, "review"] as const)
      app.set((state) => ({ ...state, planMode: phase }));
    expect(sent.map((n) => n.event)).toEqual(["planReady", "planReady"]);
    expect(rig({}).send({ event: "planReady", title: "t", body: "b" })).toEqual([]);
    expect(
      rig({ notifications: { onPlanReady: true } }).send({
        event: "planReady",
        title: "t",
        body: "b",
      }),
    ).not.toEqual([]);
  });

  it("a pane program that exits notifies by how it ended, and its switch silences it", () => {
    const { sent, app } = watched();
    announcePaneExit(app, { code: 0 });
    announcePaneExit(app, { code: 2 });
    expect(sent.map((n) => [n.event, n.title])).toEqual([
      ["paneFinished", "SyPi: pane finished"],
      ["paneFinished", "SyPi: pane failed"],
    ]);
    expect(
      rig({ notifications: { onPaneFinished: false } }).send({
        event: "paneFinished",
        title: "SyPi: pane finished",
        body: "x",
      }),
    ).toEqual([]);
  });

  it("a subscription pausing and resuming notifies each way", () => {
    const { sent, app } = watched();
    app.set((state) => ({ ...state, subscription: [PAUSE] }));
    app.set((state) => ({ ...state, subscription: [] }));
    expect(sent.map((n) => n.title)).toEqual([
      "SyPi: subscription paused",
      "SyPi: subscription resumed",
    ]);
  });
});
