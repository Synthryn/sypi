// Self-check of the inspect-channel parser/tail against a fixture in the contract's format: `node tests/e2e/core/run.mjs --selfcheck`.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hitOf, idsOf, newestFrame, nodeOf, parseFrame, tailInspect } from "./inspect.mjs";

const node = (testId, col, row, width, height, state = {}) => ({
  testId,
  role: "button",
  name: testId,
  bounds: { col, row, width, height },
  state,
});
const line = (seq, focused, nodes) =>
  `${JSON.stringify({ seq, cols: 150, rows: 44, focused, nodes })}\n`;
const first = line(1, null, [node("composer-input", 2, 40, 100, 3)]);
const second = line(2, "composer-send", [
  node("composer-input", 2, 40, 100, 3, { focused: false }),
  node("composer-send", 140, 41, 6, 1, { focused: true }),
]);

// the newest complete line wins; a half-written tail is kept for the next read
const read = newestFrame(first + second + second.slice(0, 20));
assert.equal(read.frame.seq, 2);
assert.equal(read.rest, second.slice(0, 20));
assert.equal(newestFrame("no newline yet").frame, undefined);
assert.throws(() => parseFrame('{"seq":1}'), /not an inspect frame/u);

const frame = parseFrame(second.trim());
assert.deepEqual(idsOf(frame), ["composer-input", "composer-send"]);
assert.equal(nodeOf(frame, "composer-send").state.focused, true);
assert.equal(nodeOf(frame, "nope"), undefined);
assert.throws(
  () => nodeOf({ nodes: [node("a", 0, 0, 1, 1), node("a", 1, 1, 1, 1)] }, "a"),
  /2 times/u,
);
// the pointer lands on the centre row of a multi-row node, and defaults to one row
assert.deepEqual(hitOf(node("composer-input", 2, 40, 100, 3)), { col: 2, row: 41, width: 100 });
assert.deepEqual(hitOf({ bounds: { col: 5, row: 7, width: 3 } }), { col: 5, row: 7, width: 3 });

// the tail reads appended frames incrementally, including a line that lands in two writes
const dir = mkdtempSync(join(tmpdir(), "inspect-check-"));
try {
  const file = join(dir, "inspect.jsonl");
  const tail = tailInspect(file);
  assert.equal(tail.latest(), undefined, "no file yet");
  writeFileSync(file, first);
  assert.equal(tail.latest().seq, 1);
  appendFileSync(file, second.slice(0, 30));
  assert.equal(tail.latest().seq, 1, "partial line is not a frame");
  appendFileSync(file, second.slice(30));
  assert.equal(tail.latest().seq, 2);
  assert.equal(tail.latest().seq, 2, "no new bytes: same frame");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.stdout.write("inspect self-check ok\n");
