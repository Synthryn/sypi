import { afterEach, describe, expect, it } from "vitest";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { tokenRateFeature } from "../../../../../apps/sypi/src/features/token-rate/index.ts";
import { configWith, mountFeature } from "../testing.tsx";

const SESSION = "s1";
let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(() => mounted?.uninstall());

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  let t = 0;
  const ticks = new Set<() => void>();
  const m = await mountFeature(
    tokenRateFeature({
      now: () => t,
      every: (tick) => {
        ticks.add(tick);
        return () => void ticks.delete(tick);
      },
    }),
    ["statusline"],
    {
      settings: {
        statusline: { right: "tokrate,run" },
        tokenRate: { statusSegment: true, ...settings["tokenRate"] },
      },
      columns: 120,
    },
  );
  mounted = m;
  statusline.install({ ...m });
  let seq = 0;
  m.emit({ type: "session.opened", sessionId: SESSION, seq: ++seq, title: "Work" });
  m.client.switchSession(SESSION);
  let text = "";
  let run = 0;
  const api = {
    ...m,
    startRun: () => {
      run++;
      text = "";
      m.emit({ type: "run.started", sessionId: SESSION, seq: ++seq, runId: `r${run}` });
    },
    finishRun: () =>
      m.emit({
        type: "run.finished",
        sessionId: SESSION,
        seq: ++seq,
        runId: `r${run}`,
        status: "done",
      }),
    /** Advances the clock, then the answer grows by `tokens` tokens. */
    write: (afterMs: number, tokens: number) => {
      t += afterMs;
      const first = text === "";
      text += "x".repeat(tokens * 4);
      const events = [
        ...(first
          ? [
              {
                type: "message.started" as const,
                sessionId: SESSION,
                seq: ++seq,
                messageId: `assistant-r${run}`,
                role: "assistant" as const,
              },
            ]
          : []),
        {
          type: "block.delta" as const,
          sessionId: SESSION,
          seq: ++seq,
          messageId: `assistant-r${run}`,
          blockId: `assistant-r${run}:text`,
          kind: "text" as const,
          text: "x".repeat(tokens * 4),
        },
      ];
      m.emit(...events);
    },
    /** One refresh of the segment, as its timer would do. */
    tick: async (afterMs: number) => {
      t += afterMs;
      for (const tick of ticks) tick();
      await m.settle();
    },
  };
  return api;
}

/** 40 tok/s for 3 s in 250 ms steps. */
async function stream(t: Awaited<ReturnType<typeof mount>>) {
  t.write(250, 10);
  for (let i = 0; i < 12; i++) t.write(250, 10);
  await t.tick(0);
}

describe("token rate segment", () => {
  it("draws nothing while the setting is off, however much streams", async () => {
    const t = await mount({ tokenRate: { statusSegment: false } });
    t.startRun();
    await stream(t);
    expect(t.view.frame()).not.toContain("tok/s");
  });

  it("drops the figure when the setting is turned off mid-stream and starts clean when turned on", async () => {
    const t = await mount();
    t.startRun();
    await stream(t);
    expect(t.view.frame()).toContain("tok/s");
    t.config.set(configWith({ statusline: { right: "tokrate,run" } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("tok/s");
    t.config.set(
      configWith({ statusline: { right: "tokrate,run" }, tokenRate: { statusSegment: true } }),
    );
    await t.settle();
    expect(t.view.frame()).not.toContain("tok/s");
  });

  it("shows the live figure while streaming, and nothing before the first answer text", async () => {
    const t = await mount();
    t.startRun();
    await t.tick(500);
    expect(t.view.frame()).not.toContain("tok/s");
    await stream(t);
    expect(t.view.frame()).toMatch(/\b(39|40|41) tok\/s/);
  });

  it("keeps the last figure between turns by default, and hides it with idle=hidden", async () => {
    const t = await mount();
    t.startRun();
    await stream(t);
    t.finishRun();
    await t.settle();
    expect(t.view.frame()).toMatch(/\b(39|40|41) tok\/s/);
    t.config.set(
      configWith({
        statusline: { right: "tokrate,run" },
        tokenRate: { statusSegment: true, idle: "hidden" },
      }),
    );
    await t.settle();
    expect(t.view.frame()).not.toContain("tok/s");
  });

  it("clears the old figure when the next run starts", async () => {
    const t = await mount();
    t.startRun();
    await stream(t);
    t.finishRun();
    t.startRun();
    await t.settle();
    expect(t.view.frame()).not.toContain("tok/s");
  });

  it("shows nothing during a gap of more than 2.5 s, then resumes", async () => {
    const t = await mount();
    t.startRun();
    await stream(t);
    await t.tick(3_000);
    expect(t.view.frame()).not.toContain("tok/s");
    t.write(0, 10);
    for (let i = 0; i < 8; i++) t.write(250, 10);
    await t.tick(0);
    expect(t.view.frame()).toMatch(/\b(39|40|41) tok\/s/);
  });

  it("never shows one session's figure in another, and restarts cleanly when switching back", async () => {
    const t = await mount();
    t.startRun();
    await stream(t);
    expect(t.view.frame()).toMatch(/\b(39|40|41) tok\/s/);
    t.emit({ type: "session.opened", sessionId: "s2", seq: 100, title: "Other" });
    t.client.switchSession("s2");
    await t.settle();
    expect(t.view.frame()).not.toContain("tok/s");
    t.client.switchSession(SESSION);
    await t.tick(1_000);
    t.write(0, 10);
    await t.tick(0);
    expect(t.view.frame()).not.toContain("tok/s");
  });

  it("redraws only when the figure changes", async () => {
    const t = await mount();
    t.startRun();
    await stream(t);
    let sets = 0;
    const stop = t.app.subscribe(() => sets++);
    await t.tick(0);
    await t.tick(0);
    await t.tick(0);
    stop();
    expect(sets).toBe(0);
  });
});
