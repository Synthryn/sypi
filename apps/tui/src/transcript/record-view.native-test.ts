import assert from "node:assert/strict";
import test from "node:test";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
import { createTranscriptNavigation } from "./navigation.tsx";

await prepareFullPresentation();

const GREET = "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}";
const PATCH =
  "--- a/notes.txt\n+++ b/notes.txt\n@@ -1,2 +1,2 @@\n-before\n+after approved edit\n same";
const USER =
  "Please read allowed/notes.txt and replace the first line, then summarise what you did in a few sentences so I can review it quickly.";

const transcript: readonly RuntimeTranscriptEntry[] = [
  { id: "u1", kind: "user", status: "completed", content: USER },
  {
    id: "t1",
    kind: "tool",
    status: "completed",
    title: "edit-1",
    content: "allowed/notes.txt · +3 / -2 · collapsed diff",
    original: { submissionId: "s", effectId: "edit-1" },
  },
  { id: "t2", kind: "tool", status: "failed", title: "edit-2", content: "Tool result · failed" },
  {
    id: "a1",
    kind: "assistant",
    status: "completed",
    content: `Done.\n\n\`\`\`ts\n${GREET}\n\`\`\`\n\n\`\`\`diff\n${PATCH}\n\`\`\`\nBye.`,
  },
  { id: "a2", kind: "assistant", status: "running", content: "Still typ" },
];

function snapshot(): RuntimeClientSnapshot {
  return {
    connection: "connected",
    profile: { id: "profile-1", label: "Work" },
    projection: {
      version: { major: 1, minor: 0 },
      identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
      cursor: "0",
      recent: [],
      submissions: [],
      completedStreams: [],
      waitingApprovals: [],
      runtime: "quiescent",
    },
    transcript,
  };
}

for (const columns of [80, 120]) {
  void test(`transcript blocks at ${columns} columns wrap, keep code and patches whole, and copy exact blocks`, async () => {
    const navigation = createTranscriptNavigation(snapshot());
    const copied: string[] = [];
    const actions = { ...navigation.actions };
    const renderer = renderView(navigation.source, {
      viewport: { columns, rows: 70 },
      actions,
    });
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      const frame = renderer.screen.captureText();
      for (const line of frame.split("\n"))
        assert.ok(line.length <= columns, `line wider than ${columns}: ${line}`);

      // Wrapped, never clipped: the end of the long message is on screen.
      assert.match(frame, /review it\s+quickly\./u);
      // Tool results: heading with status, path with counts, no raw outcome sentence.
      assert.match(frame, /edit-1/u);
      assert.match(frame, /allowed\/notes\.txt\s+\+3 −2 · collapsed diff/u);
      assert.match(frame, /edit-2 · failed/u);
      assert.doesNotMatch(frame, /Tool result · failed/u);
      renderer.screen.getByRole("button", { name: "Expand result edit-1" });
      // Fenced blocks leave prose as cards; the markers never show.
      assert.doesNotMatch(frame, /```/u);
      assert.match(frame, /export function greet/u);
      assert.match(frame, /after approved edit/u);
      assert.match(frame, /Bye\./u);
      // The running turn shows its own indicator.
      assert.match(frame, /writing…/u);

      // No clipboard configured: the affordance is visible but inert.
      await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name: "Copy block 1 of SyPi" }),
      );
      await renderer.user.idle();
      assert.equal(copied.length, 0);
      assert.doesNotMatch(renderer.screen.captureText(), /copied for test/u);

      navigation.setCopy((text) => {
        copied.push(text);
        return Promise.resolve("copied for test");
      });
      Object.assign(actions, navigation.actions);
      await navigation.source.whenIdle();
      await renderer.user.idle();
      for (const name of ["Copy block 1 of SyPi", "Copy block 2 of SyPi"]) {
        const result = await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name }),
        );
        assert.ok(result.ok);
        await renderer.user.idle();
        await navigation.source.whenIdle();
      }
      assert.deepEqual(copied, [GREET, PATCH]);
      assert.match(renderer.screen.captureText(), /copied for test/u);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      navigation.dispose();
    }
  });
}
