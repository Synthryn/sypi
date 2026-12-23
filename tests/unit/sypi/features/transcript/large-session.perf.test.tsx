import { afterEach, expect, it } from "vitest";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

let seq = 0;
// Requests and replies alternate, as in a real session: consecutive assistant messages would
// merge into one bubble (`transcript.groupReplies`), and 10,000 of them are not a real turn.
const message = (id: string, text: string): UiEvent[] => [
  {
    sessionId: "s1",
    seq: ++seq,
    type: "message.started",
    messageId: id,
    role: seq % 4 === 1 ? "user" : "assistant",
  },
  { sessionId: "s1", seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
];

it("appending to a 10,000-message session at the tail stays fast and keeps following", async () => {
  const t = await mountFeature(transcriptFeature, ["transcript"]);
  mounted = t;
  t.client.switchSession("s1");
  const events: UiEvent[] = [];
  for (let i = 0; i < 10_000; i++) events.push(...message(`p${i}`, `message number ${i}`));
  t.client.push(...events);
  t.client.flush();
  await t.settle();
  const times: number[] = [];
  for (let i = 0; i < 30; i++) {
    const started = performance.now();
    t.emit(...message(`n${i}`, `appended ${i}`));
    await t.settle();
    times.push(performance.now() - started);
  }
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const worst = Math.max(...times);
  // oxlint-disable-next-line no-console -- the measured frame time is the deliverable
  console.log(`transcript 10k append: mean ${mean.toFixed(1)} ms, worst ${worst.toFixed(1)} ms`);
  expect(t.view.frame()).toContain("appended 29");
  expect(t.view.frame()).not.toContain("Jump to live");
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(mean).toBeLessThan(100);
});

it("a 10,000-message session mounts and scrolls within frame budget", async () => {
  const started = performance.now();
  const t = await mountFeature(transcriptFeature, ["transcript"], { columns: 100 });
  mounted = t;
  t.client.switchSession("s1");
  const events: UiEvent[] = [];
  for (let i = 0; i < 10_000; i++) events.push(...message(`m${i}`, `message number ${i}`));
  t.client.push(...events);
  t.client.flush();
  await t.settle();
  const mountMs = performance.now() - started;
  expect(t.view.frame()).toContain("message number 9999");
  const target = t.view.getByText(/message number 9999/u);
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    await t.view.user.scroll(target, -5);
    times.push(performance.now() - t0);
  }
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  // oxlint-disable-next-line no-console -- the measured frame time is the deliverable
  console.log(
    `transcript 10k: mount+first frame ${mountMs.toFixed(0)} ms, scroll mean ${mean.toFixed(1)} ms`,
  );
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(mountMs).toBeLessThan(5000);
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(mean).toBeLessThan(100);
});

it("a single assistant turn of 10,000 messages mounts within budget and follows its tail", async () => {
  const started = performance.now();
  const t = await mountFeature(transcriptFeature, ["transcript"], { columns: 100 });
  mounted = t;
  t.client.switchSession("s1");
  const events: UiEvent[] = [
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: "ask", role: "user" },
    {
      sessionId: "s1",
      seq: ++seq,
      type: "block.delta",
      messageId: "ask",
      blockId: "ask-b",
      text: "go",
    },
  ];
  for (let i = 0; i < 10_000; i++) {
    events.push(
      {
        sessionId: "s1",
        seq: ++seq,
        type: "message.started",
        messageId: `r${i}`,
        role: "assistant",
      },
      {
        sessionId: "s1",
        seq: ++seq,
        type: "block.delta",
        messageId: `r${i}`,
        blockId: `r${i}-b`,
        text: `step number ${i}`,
      },
    );
  }
  t.client.push(...events);
  t.client.flush();
  await t.settle();
  const mountMs = performance.now() - started;
  // oxlint-disable-next-line no-console -- the measured frame time is the deliverable
  console.log(`transcript one 10k-message turn: mount+first frame ${mountMs.toFixed(0)} ms`);
  expect(t.view.frame()).toContain("step number 9999");
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(mountMs).toBeLessThan(5000);
});
