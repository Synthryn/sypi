import assert from "node:assert";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { Markdown } from "../src/components/markdown.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";

const WIDTH = 88;
const SAMPLES = 25;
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

void test("reports bounded long-transcript markdown redraw median and p95", () => {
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
  const p95 = percentile(samples, 0.95);
  assert.strictEqual(samples.length, SAMPLES);
  assert.ok(Number.isFinite(median) && Number.isFinite(p95) && p95 >= median);
  process.stdout.write(
    `markdown redraw benchmark median=${median.toFixed(3)}ms p95=${p95.toFixed(3)}ms samples=${SAMPLES}\n`,
  );
});
