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

    await expect(stream.result()).rejects.toThrow(/without a final result/);
  });

  it("stops iteration once ended", async () => {
    const stream = createStream();
    stream.push("chunk");
    stream.end();

    const seen: string[] = [];
    for await (const event of stream) seen.push(event);
    expect(seen).toEqual(["chunk"]);
  });
});
