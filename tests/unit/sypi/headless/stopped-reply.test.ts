import { expect, it } from "vitest";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { io, start } from "./harness.ts";

/** A reply that streams `text` and then waits until the run is stopped. */
const unended = (text: string, signal: AbortSignal | null | undefined): Response =>
  new Response(
    new ReadableStream({
      start(stream) {
        const event = {
          id: "c",
          object: "chat.completion.chunk",
          created: 1_800_000_000,
          model: "qwen-3.8-27b",
          choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
        };
        stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        signal?.addEventListener("abort", () => stream.error(new Error("aborted")), { once: true });
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

it.each([
  ["plain words", "the rest of it"],
  [
    "a secret, which the saved reply masks",
    `the key ${["sk-ant", "api03"].join("-")}-${"aB3".repeat(16)} here`,
  ],
])("--screen-reader reads a stopped reply once: %s", async (_name, rest) => {
  const runtime = await start({
    fetcher: async (_body, signal) => unended(`Reading now. ${rest}`, signal),
  });
  let interrupt: (() => boolean) | undefined;
  const streams = io();
  const done = runHeadless(
    ["--screen-reader"],
    { ...streams, interruptible: (value) => void (interrupt = value) },
    {},
    runtime.open,
    (async function* () {
      yield "go";
      await eventually(() => expect(streams.out).toContain("Reply stopped."));
      yield "/quit";
    })(),
  );
  await eventually(() => expect(streams.out).toContain("Reading now.\n"));
  expect(interrupt?.()).toBe(true);
  await done;
  expect(streams.out).toContain(`\nReading now.\n${rest}\nReply stopped.\nYour message:\n`);
});
