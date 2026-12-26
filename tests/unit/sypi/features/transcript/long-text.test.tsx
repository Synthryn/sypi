import { afterEach, describe, expect, it } from "vitest";
import { FIND_OPEN } from "../../../../../apps/sypi/src/features/find-bar/index.tsx";
import { mountFind, S, StoredHistory } from "../find-bar/find-fixture.tsx";

let mounted: Awaited<ReturnType<typeof mountFind>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const paragraph = `${"word ".repeat(13_200)}needle`;
const diff = `${`+ const a = "b"; // text\n`.repeat(20_000)}needle`;
const code = `\`\`\`\n${`${"x".repeat(43)}\n`.repeat(1_500)}\`\`\`\nneedle`;
const codeLine = `\`\`\`\n${"x".repeat(70_000)}\n\`\`\`\nneedle`;

async function show(
  role: "assistant" | "user",
  kind: "text" | "thinking",
  text: string,
  thinkingCollapsed = false,
) {
  const t = await mountFind(new StoredHistory(0), 0, {
    transcript: { groupReplies: false, thinkingCollapsed },
  });
  mounted = t;
  t.client.push({ sessionId: S, seq: 900, type: "message.started", messageId: "m", role }, {
    sessionId: S,
    seq: 901,
    type: "block.delta",
    messageId: "m",
    blockId: "m-b",
    kind,
    text,
  } as never);
  t.client.flush();
  await t.settle();
  return t;
}

describe.each([
  ["paragraph", paragraph],
  ["diff", diff],
  ["code", code],
  ["codeLine", codeLine],
])("a very long %s", (_name, text) => {
  it.each([
    ["assistant", "text"],
    ["user", "text"],
    ["assistant", "thinking"],
  ] as const)("is drawn: %s %s", async (role, kind) => {
    const t = await show(role, kind, text);
    expect(t.view.frame()).not.toContain("could not be drawn");
    expect(t.view.frame()).toContain("needle");
  });
  it("is drawn while searching", async () => {
    const t = await show("assistant", "text", text);
    await t.actions.run(FIND_OPEN);
    await t.settle();
    await t.view.user.keyboard("needle");
    await t.settle();
    expect(t.view.frame()).not.toContain("could not be drawn");
    expect(t.view.frame()).toContain("needle");
  });
});

it("draws a search for a word on each of 20,000 lines", async () => {
  const t = await show("assistant", "text", diff);
  await t.actions.run(FIND_OPEN);
  await t.settle();
  await t.view.user.keyboard("const");
  await t.settle();
  expect(t.view.frame()).not.toContain("could not be drawn");
  expect(t.view.frame()).toContain("const a");
});

it("draws the closed row of thinking that is one very long line", async () => {
  const t = await show("assistant", "thinking", paragraph, true);
  expect(t.view.frame()).toContain("word word");
  expect(t.view.frame()).not.toContain("could not be drawn");
});
