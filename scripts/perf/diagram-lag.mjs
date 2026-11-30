// Keypress-echo lag while a 150-node flowchart is drawn: "main" draws on this thread (what the
// client did before the worker), "worker" goes through the diagram pool. Keypresses are simulated by
// timers planned every 5 ms up front, so a blocked thread delays all of those due during the block.
// Run: node scripts/perf/diagram-lag.mjs   (prints one JSON line per mode)
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { percentile } from "./lib.mjs";

const engine = join(
  import.meta.dirname,
  "..",
  "..",
  "apps",
  "sypi",
  "src",
  "features",
  "diagrams",
  "engine",
);
const load = (file) => import(pathToFileURL(join(engine, file)).href);
const [{ mermaidScene }, { draw }, { builtin }] = await Promise.all([
  load("mermaid.ts"),
  load("scene.ts"),
  load("pool.ts"),
]);
const palette = {
  canvas: "#101014",
  surface: "#1b1b22",
  raised: "#24242d",
  ink: "#e8e8f0",
  subtle: "#8888a0",
  border: "#3a3a48",
  accent: "#7c5cff",
};
const nodes = 150;
// A tree with cross links and a few back edges: layout cost grows with crossings, not node count.
const edges = Array.from({ length: nodes }, (_, i) => [
  ` N${i}[Node ${i}] --> N${2 * i + 1}[Node ${2 * i + 1}]`,
  ` N${i} --> N${2 * i + 2}`,
  ...(i % 5 === 0 && i > 8 ? [` N${i} -.-> N${i - 7}`] : []),
])
  .flat()
  .filter((_, k, all) => all[k].match(/N(\d+)\b.*N(\d+)/)?.[2] < nodes);
const source = `flowchart TD\n${edges.join("\n")}`;
const look = { palette, textSize: 2 };
const job = { type: "flowchart", source, look, scale: 2, maxWidth: 4000, maxHeight: 4000 };

async function measure(mode) {
  const lateness = [];
  const start = performance.now();
  const total = 100; // a 500 ms window: the render fills a large part of it
  const timers = new Promise((done) => {
    for (let k = 0; k <= total; k++)
      setTimeout(() => {
        lateness.push(performance.now() - start - k * 5);
        if (k === total) done();
      }, k * 5);
  });
  await new Promise((next) => setTimeout(next, 50));
  const began = performance.now();
  if (mode === "main") draw(mermaidScene("flowchart", source, look), look, 2, 4000, 4000);
  else await builtin.draw(job, undefined);
  const took = performance.now() - began;
  await timers;
  return { took, p95: percentile(lateness, 95), max: Math.max(...lateness) };
}

for (const mode of ["main", "worker"]) {
  await measure(mode); // warm-up (module load, JIT, worker boot)
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await measure(mode));
  const mid = (key) => runs.map((r) => r[key]).toSorted((a, b) => a - b)[1];
  console.log(
    JSON.stringify({
      mode,
      nodes,
      renderMs: +mid("took").toFixed(0),
      echoP95Ms: +mid("p95").toFixed(1),
      echoMaxMs: +mid("max").toFixed(0),
    }),
  );
}
