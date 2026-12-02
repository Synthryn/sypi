import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

const S = "s1";
let seq = 0;
const start = (): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "run.started", runId: "r1" },
  { sessionId: S, seq: ++seq, type: "message.started", messageId: "u1", role: "user" },
  { sessionId: S, seq: ++seq, type: "block.delta", messageId: "u1", blockId: "ub", text: "hi" },
  { sessionId: S, seq: ++seq, type: "message.started", messageId: "a1", role: "assistant" },
  {
    sessionId: S,
    seq: ++seq,
    type: "block.delta",
    messageId: "a1",
    blockId: "ab",
    text: "partial",
  },
];
const finish = (): UiEvent => ({
  sessionId: S,
  seq: ++seq,
  type: "run.finished",
  runId: "r1",
  status: "done",
});

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  mounted = await mountFeature(transcriptFeature, ["transcript"], { settings });
  mounted.client.switchSession(S);
  mounted.emit({ sessionId: S, seq: ++seq, type: "session.opened", title: "t" });
  return mounted;
}

beforeEach(() => {
  seq = 0;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("the live reply", () => {
  it("animates only while it streams: no timer once the run ends or while idle", async () => {
    const { emit, settle } = await mount();
    const idle = vi.getTimerCount();
    emit(...start());
    await settle();
    expect(vi.getTimerCount()).toBeGreaterThan(idle);
    emit(finish());
    await settle();
    expect(vi.getTimerCount()).toBe(idle);
  });

  it.each([
    // Only the header's running time may tick when the pulse is off; nothing at all when motion is reduced.
    ["off", { progress: { livePulse: "off" } }, 1],
    ["reduced motion", { progress: { reduceMotion: true } }, 0],
  ])("holds still with %s", async (_name, settings, most) => {
    const { emit, settle } = await mount(settings);
    const base = vi.getTimerCount();
    emit(...start());
    await settle();
    expect(vi.getTimerCount() - base).toBeLessThanOrEqual(most);
  });

  it("keeps the reply readable while the shimmer sweeps and when the setting changes", async () => {
    const { view, emit, config, settle } = await mount();
    emit(...start());
    await settle();
    expect(view.frame()).toContain("\u25c7");
    expect(view.frame()).toContain("partial");
    config.set(configWith({ progress: { livePulse: "pulse" } }));
    await settle();
    expect(view.frame()).toContain("partial");
  });
});
