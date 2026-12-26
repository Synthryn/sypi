import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  builtin,
  createPool,
  type Job,
} from "../../../../../../../apps/sypi/src/features/diagrams/engine/pool.ts";
import { render } from "../../../../../../../apps/sypi/src/features/diagrams/engine/render.ts";
import { optionsOf, paletteOf, scratch } from "./helpers.ts";

const FLOW = "flowchart TD\n A[Start] --> B{Ready?}\n B -->|yes| C[Go]";
const big = (nodes: number) =>
  `flowchart TD\n${Array.from({ length: nodes }, (_, i) => ` N${i}[Node ${i}] --> N${i + 1}[Node ${i + 1}]`).join("\n")}`;
const job = (source: string): Job => ({
  type: "flowchart",
  source,
  look: { palette: paletteOf("synthryn"), textSize: 2 },
  scale: 2,
  maxWidth: 2000,
  maxHeight: 2000,
});
const draw = (source: string, directory: string, signal?: AbortSignal) =>
  render(
    { source, kind: "mermaid" },
    optionsOf({ maxWidth: 8000, maxHeight: 8000 }),
    paletteOf("synthryn"),
    directory,
    signal,
  );

describe("built-in drawing worker", () => {
  it("answers later, not during the call: the event loop keeps turning meanwhile", async () => {
    let turns = 0;
    const state = { finished: false };
    const pending = draw(big(40), scratch("async")).finally(() => (state.finished = true));
    while (!state.finished) {
      await new Promise((next) => setImmediate(next));
      turns += 1;
    }
    expect(await pending).toMatchObject({ engine: "builtin", cached: false });
    expect(turns).toBeGreaterThan(1);
  });

  it("is skipped on a cache hit", async () => {
    const directory = scratch("hit");
    await draw(FLOW, directory);
    const before = builtin.started;
    const again = await draw(FLOW, directory);
    expect(again.cached).toBe(true);
    expect(builtin.started).toBe(before);
  });

  it("stops a drawing the caller no longer wants, and still draws the next", async () => {
    const stop = new AbortController();
    const running = draw(big(40), scratch("stopped"), stop.signal);
    const queued = draw(FLOW, scratch("queued"));
    const outcome = running.catch((error: Error) => error.message);
    stop.abort();
    expect(await outcome).toContain("stopped");
    expect(await queued).toMatchObject({ cached: false });
  });

  it("rejects at once for a signal that is already aborted", async () => {
    const stop = new AbortController();
    stop.abort();
    const before = builtin.started;
    await expect(draw(FLOW, scratch("early"), stop.signal)).rejects.toThrow("stopped");
    expect(builtin.started).toBe(before);
  });

  it("starts a fresh worker for the next burst: none is kept at idle", async () => {
    await draw(FLOW, scratch("burst-a"));
    const before = builtin.started;
    await draw(`${FLOW}\n C --> D`, scratch("burst-b"));
    expect(builtin.started).toBe(before + 1);
  });

  it("reports a worker that throws, and recovers for the next job", async () => {
    const file = join(scratch("broken"), "worker.mjs");
    writeFileSync(
      file,
      `import { parentPort } from "node:worker_threads";

parentPort.on("message", (job) => {
  if (job.source === "bad") throw new Error("boom");
  parentPort.postMessage({ png: new Uint8Array([1]) });
});
`,
    );
    const pool = createPool(() => pathToFileURL(file));
    await expect(pool.draw(job("bad"), undefined)).rejects.toThrow("boom");
    expect([...(await pool.draw(job(FLOW), undefined))]).toEqual([1]);
    expect(pool.started).toBe(2);
  });

  it("reports a worker that cannot start", async () => {
    const pool = createPool(() => {
      throw new Error("missing");
    });
    await expect(pool.draw(job(FLOW), undefined)).rejects.toThrow("missing");
  });
});
