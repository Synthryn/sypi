import { parentPort } from "node:worker_threads";
import { TooLarge } from "./flow-draw.ts";
import { mermaidScene } from "./mermaid.ts";
import { draw, fitFactor, MIN_SCALE, tooLarge } from "./scene.ts";
import { SyntaxProblem } from "./source.ts";
import type { Job, Reply } from "./pool.ts";

const port = parentPort;
const send = port?.postMessage.bind(port);

/** Draws one job for the pool in `pool.ts`; this file runs only inside the worker thread. */
port?.on("message", (job: Job) => {
  let reply: Reply;
  try {
    const look = { ...job.look, wrapWidth: job.maxWidth / job.scale };
    const scene = mermaidScene(job.type, job.source, look);
    const fit = fitFactor(
      scene.width * job.scale,
      scene.height * job.scale,
      job.maxWidth,
      job.maxHeight,
    );
    reply =
      fit < MIN_SCALE
        ? { problem: `Mermaid ${job.type} diagram: ${tooLarge(fit)}` }
        : { png: draw(scene, look, job.scale, job.maxWidth, job.maxHeight).png };
  } catch (error) {
    reply =
      error instanceof SyntaxProblem || error instanceof TooLarge
        ? { problem: `Mermaid ${job.type} diagram: ${error.message}` }
        : { failure: error instanceof Error ? error.message : String(error) };
  }
  send?.(reply);
});
