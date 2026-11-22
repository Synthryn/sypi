import { afterEach, expect, it } from "vitest";
import type { UiEvent } from "../../state/events.ts";
import { mountFeature } from "../testing.tsx";
import { transcriptFeature } from "./index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

let seq = 0;
const message = (id: string, text: string): UiEvent[] => [
  { sessionId: "s1", seq: ++seq, type: "message.started", messageId: id, role: "assistant" },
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
  expect(mean).toBeLessThan(100);
});
