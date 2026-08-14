import { describe, expect, it } from "vitest";
import { EventStream } from "../src/utils/event-stream.ts";

function createStream(): EventStream<string, string> {
  return new EventStream<string, string>(
    (event) => event === "done",
    (event) => event,
  );
}

describe("EventStream", () => {
  it("resolves the final result from the terminal event", async () => {
    const stream = createStream();
    stream.push("chunk");
    stream.push("done");
    stream.end();

    await expect(stream.result()).resolves.toBe("done");
  });

  it("resolves the final result handed to end()", async () => {
    const stream = createStream();
    stream.push("chunk");
    stream.end("done");

    await expect(stream.result()).resolves.toBe("done");
  });

  it("rejects rather than hanging when the stream ends with no final result", async () => {
    const stream = createStream();
    stream.push("chunk");
    stream.end();

    await expect(stream.result()).rejects.toMatchObject({ reason: "eof" });
  });

  it("rejects the result and closes iteration when aborted", async () => {
    const stream = createStream();
    stream.abort("caller stopped");

    await expect(stream.result()).rejects.toMatchObject({ reason: "aborted" });
    await expect(stream[Symbol.asyncIterator]().next()).resolves.toEqual({
      value: undefined,
      done: true,
    });
  });

  it("stops iteration once ended", async () => {
    const stream = createStream();
    stream.push("chunk");
    stream.end();

    const seen: string[] = [];
    for await (const event of stream) seen.push(event);
    expect(seen).toEqual(["chunk"]);
  });

  it("preserves a large buffered stream in FIFO order", async () => {
    const stream = createStream();
    const expected = Array.from({ length: 4096 }, (_, index) => `chunk-${index}`);
    for (const event of expected) stream.push(event);
    stream.push("done");
    stream.end();

    const seen: string[] = [];
    for await (const event of stream) seen.push(event);

    expect(seen).toEqual([...expected, "done"]);
    await expect(stream.result()).resolves.toBe("done");
  });

  it("wakes pending iterators in FIFO order when the stream ends", async () => {
    const stream = createStream();
    const firstIterator = stream[Symbol.asyncIterator]();
    const secondIterator = stream[Symbol.asyncIterator]();
    const first = firstIterator.next();
    const second = secondIterator.next();
    await Promise.resolve();

    stream.push("first");
    stream.push("second");
    stream.end("done");

    await expect(first).resolves.toEqual({ value: "first", done: false });
    await expect(second).resolves.toEqual({ value: "second", done: false });
  });
});
