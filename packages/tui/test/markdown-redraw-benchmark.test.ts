import assert from "node:assert";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { Markdown } from "../src/components/markdown.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";

const WIDTH = 88;
const SAMPLES = 25;
// A warm redraw of this transcript costs single-digit milliseconds on a
// developer machine and under 40ms on the slowest CI runner, so the budget
// only fires on an order-of-magnitude regression. The median, not the p95, is
// the guarded statistic: a shared runner's GC and JIT spikes land in the tail.
const MEDIAN_BUDGET_MS = 150;
const FIXED_TRANSCRIPT = Array.from(
  { length: 80 },
  (_, index) =>
    `## Turn ${index + 1}\n\n- stable transcript content ${index + 1}\n- preserves markdown layout\n`,
).join("\n");
const STREAMED_TAIL =
  "\n```mermaid\ngraph TD\nstart[Start] --> check{Ready?}\ncheck --> done[Done]";

function percentile(samples: readonly number[], fraction: number): number {
  const sorted = samples.toSorted((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)] ?? 0;
}

void test("redraws a long streaming transcript within the median budget", () => {
  const markdown = new Markdown(FIXED_TRANSCRIPT, 0, 0, defaultMarkdownTheme);
  for (let index = 0; index < 5; index++) markdown.render(WIDTH);

  const samples: number[] = [];
  for (let index = 0; index < SAMPLES; index++) {
    markdown.setText(`${FIXED_TRANSCRIPT}${STREAMED_TAIL}\ncheck --> node${index}[Node ${index}]`);
    const start = performance.now();
    const lines = markdown.render(WIDTH);
    samples.push(performance.now() - start);
    assert.ok(lines.length > 80);
  }

  const median = percentile(samples, 0.5);
  assert.ok(
    median < MEDIAN_BUDGET_MS,
    `median redraw ${median.toFixed(3)}ms exceeds the ${MEDIAN_BUDGET_MS}ms budget`,
  );
});
