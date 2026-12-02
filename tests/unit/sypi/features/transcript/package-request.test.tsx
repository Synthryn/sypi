import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { packageRequest } from "../../../../../apps/sypi/src/features/transcript/package-request.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

async function show(text: string, transcript = {}) {
  const m = await mountFeature(transcriptFeature, ["transcript"], {
    columns: 70,
    settings: { transcript },
  });
  mounted = m;
  m.client.switchSession("s1");
  m.emit(
    { sessionId: "s1", seq: 1, type: "message.started", messageId: "u", role: "user" },
    { sessionId: "s1", seq: 2, type: "block.delta", messageId: "u", blockId: "u-b", text },
  );
  await m.settle();
  return m;
}
const ASKED = "[Package local:sypi-advisor/advisor; delegate advisor]\nShould I split the parser?";

describe("a question a package asked the model", () => {
  it("is a quiet line naming the package, not a chat bubble holding the host's prompt", async () => {
    const m = await show(ASKED);
    const frame = m.view.frame();
    expect(frame).toContain("Asked");
    expect(frame).toContain("advisor · advisor");
    expect(frame).not.toContain("[Package");
    expect(frame).not.toContain("Should I split the parser?");
    expect(frame).not.toMatch(/[╭┌]/u);
  });

  it("unfolds to the text that was sent when the setting says so, and the words are settings", async () => {
    const open = await show(ASKED, { packageRequestCollapsed: false });
    expect(open.view.frame()).toContain("Should I split the parser?");
    open.config.set(configWith({ transcript: { packageRequestLabel: "Sent to" } }));
    await open.settle();
    expect(open.view.frame()).toContain("Sent to");
  });

  it("leaves a user's own message alone, even one that starts with a bracket", async () => {
    const m = await show("[Package] is what I typed");
    expect(m.view.frame()).toContain("[Package] is what I typed");
    expect(packageRequest("[Package local:x/y]no newline")).toBeUndefined();
    expect(packageRequest("[Package local:sypi-plan/plan]\nDraft a plan")).toEqual({
      packageId: "plan",
      role: undefined,
      body: "Draft a plan",
    });
  });
});

describe("the model's reply to a package's question", () => {
  const REPLY = '{"subject":"fix: parser","body":""}';
  async function answered(transcript = {}) {
    const m = await show("[Package local:sypi-git/git]\nWrite a commit message", transcript);
    m.emit(
      { sessionId: "s1", seq: 3, type: "message.started", messageId: "a", role: "assistant" },
      { sessionId: "s1", seq: 4, type: "block.delta", messageId: "a", blockId: "a-b", text: REPLY },
    );
    await m.settle();
    return m;
  }

  it("is not a chat message: no raw JSON next to the quiet line", async () => {
    const frame = (await answered()).view.frame();
    expect(frame).toContain("git");
    expect(frame).not.toContain("fix: parser");
  });

  it("stays out of the chat even when the request line is unfolded", async () => {
    const frame = (await answered({ packageRequestCollapsed: false })).view.frame();
    expect(frame).toContain("Write a commit message");
    expect(frame).not.toContain("fix: parser");
  });
});
