import assert from "node:assert/strict";
import test from "node:test";
import { renderNode, renderView } from "../../../../tests/helpers/react-view.ts";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
import { createTranscriptNavigation } from "./navigation.tsx";
import { createMinimalTranscriptNavigation } from "./minimal-navigation.tsx";
import { createElement } from "react";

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
      assert.ok(frame.split("\n").length > 1, "the view rendered rows");
      for (const line of frame.split("\n"))
        assert.ok(line.length <= columns, `line wider than ${columns}: ${line}`);

      // Wrapped, never clipped: the end of the long message is on screen.
      assert.match(frame, /review\s+it\s+quickly\./u);
      // Role chips: YOU heads a bordered message card, SYPI heads the reply; each on its own fill.
      assert.match(frame, /^[\s│]*YOU[\s│]*$/mu);
      assert.match(frame, /^[\s│]*SYPI[\s│]*$/mu);
      // The tool summary is one bordered row with the details control at its end.
      assert.match(
        frame,
        /│\s*✓\s+edit-1\s+allowed\/notes\.txt\s+\+3 −2 · collapsed diff\s+›\s+│/u,
      );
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
      // The diff card: file header with counts, a line-number gutter, full-row tint per change.
      assert.match(frame, /^\s*notes\.txt\s+\+1 −1\s+Copy$/mu);
      assert.match(frame, /^\s+1 − before$/mu);
      assert.match(frame, /^\s+1 \+ after approved edit$/mu);
      assert.match(frame, /^\s+2 {3}same$/mu);
      const rows = frame.split("\n");
      const rowBackgrounds = (needle: RegExp): Set<string | undefined> => {
        const row = rows.findIndex((line) => needle.test(line));
        assert.ok(row >= 0, `no row for ${needle}`);
        const styles = new Set<string | undefined>();
        for (const span of renderer.frame.spans.filter((candidate) => candidate.row === row))
          styles.add(renderer.frame.styles.find(({ id }) => id === span.styleId)?.background);
        return styles;
      };
      const added = rowBackgrounds(/1 \+ after approved edit/u);
      const removed = rowBackgrounds(/1 − before/u);
      const context = rowBackgrounds(/2 {3}same/u);
      assert.equal(added.size, 1, "an added row is one tint end to end");
      assert.equal(removed.size, 1, "a removed row is one tint end to end");
      assert.equal(context.size, 1);
      assert.notDeepEqual([...added], [...removed]);
      assert.notDeepEqual([...added], [...context]);
      assert.notDeepEqual([...removed], [...context]);
      assert.match(frame, /Bye\./u);
      const you = rowBackgrounds(/YOU/u);
      const sypi = rowBackgrounds(/SYPI/u);
      assert.ok(you.size >= 2, "the YOU chip is filled inside the card");
      assert.ok(sypi.size >= 1 && [...sypi].every((fill) => fill !== undefined));
      assert.notDeepEqual(
        [...you].toSorted((a, b) => String(a).localeCompare(String(b))),
        [...sypi].toSorted((a, b) => String(a).localeCompare(String(b))),
        "each role has its own fill",
      );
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

void test("Minimal transcript draws bare lines: > user marker, ✓ tool lines, ± diff lines", async () => {
  const navigation = createMinimalTranscriptNavigation(snapshot());
  const renderer = renderNode(createElement(navigation.Component, { columns: 100, rows: 60 }), {
    viewport: { columns: 100, rows: 60 },
    actions: navigation.actions,
  });
  try {
    const frame = renderer.screen.captureText();
    assert.match(frame, /^> Please read allowed\/notes\.txt/mu);
    // The wrapped second line hangs under the text, not under the marker.
    assert.match(frame, /^ {2}\S.*quickly\./mu);
    assert.match(frame, /^✓\s+edit-1\s+allowed\/notes\.txt\s+\+3 −2 · collapsed diff\s+›$/mu);
    assert.match(frame, /^✗\s+edit-2 · failed$/mu);
    assert.match(frame, /^notes\.txt\s+Copy$/mu);
    assert.match(frame, /^−  before$/mu);
    assert.match(frame, /^\+  after approved edit$/mu);
    // No cards, labels or borders.
    assert.doesNotMatch(frame, /[╭╰│]|YOU|SYPI/u);
    renderer.screen.getByRole("button", { name: "Expand result edit-1" });
  } finally {
    assert.equal(renderer.dispose().ok, true);
    navigation.dispose();
  }
});
