import { parentPort } from "node:worker_threads";
import { TooLarge } from "./flow-draw.ts";
import { mermaidScene } from "./mermaid.ts";
import { draw } from "./scene.ts";
import { SyntaxProblem } from "./source.ts";
import type { Job, Reply } from "./pool.ts";

const port = parentPort;
const send = port?.postMessage.bind(port);

/** Draws one job for the pool in `pool.ts`; this file runs only inside the worker thread. */
port?.on("message", (job: Job) => {
  let reply: Reply;
  try {
    const picture = draw(
      mermaidScene(job.type, job.source, job.look),
      job.look,
      job.scale,
      job.maxWidth,
      job.maxHeight,
    );
    reply = { png: picture.png };
  } catch (error) {
    reply =
      error instanceof SyntaxProblem || error instanceof TooLarge
        ? { problem: `Mermaid ${job.type} diagram: ${error.message}` }
        : { failure: error instanceof Error ? error.message : String(error) };
  }
  send?.(reply);
});
