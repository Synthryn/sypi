import { expect, it } from "vitest";
import { Recorder } from "../src/recorder.ts";

it("the newest committed reply is what /speak reads, before any later request shows the history", () => {
  const recorder = new Recorder();
  expect(recorder.lastReply("s")).toBeUndefined();
  recorder.messages("s", [
    { role: "user", text: "hi" },
    { role: "assistant", text: "first" },
  ]);
  recorder.reply("s", "newest");
  recorder.reply("s", "   ");
  expect(recorder.lastReply("s")).toBe("newest");
  expect(recorder.lastReply("other")).toBeUndefined();
});
