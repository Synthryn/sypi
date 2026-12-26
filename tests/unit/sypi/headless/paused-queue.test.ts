import { expect, it } from "vitest";
import { io, run, sse, start } from "./harness.ts";

it("--continue on a paused queue exits with the reason and withdraws the message", async () => {
  const apiKey = "sk-offline-paused-queue-0123456789";
  // A model that repeats the account's key leaves the turn's outcome unknown, which holds the queue.
  const runtime = await start({
    apiKey,
    fetcher: (body) =>
      Promise.resolve(
        sse({ content: body.includes("second question") ? "answer" : `key ${apiKey}` }, "stop"),
      ),
  });
  expect(await run(runtime, ["--print", "first question"], io())).toBe(1);
  const requests = runtime.bodies.length;

  const second = io();
  expect(await run(runtime, ["--print", "second question", "--continue=last"], second)).toBe(1);
  expect(second.err).toContain("the session's queue is paused, so the message was not run");
  expect(second.err).toContain("/continue-queue");

  // Withdrawn: the same command fails the same way and never reaches the model.
  expect(await run(runtime, ["--print", "second question", "--continue=last"], io())).toBe(1);
  expect(runtime.bodies.length).toBe(requests);
});
