import assert from "node:assert";
import { describe, it } from "node:test";
import { KillRing } from "../src/kill-ring.ts";

void describe("KillRing rotate", () => {
  void it("is a no-op on an empty ring", () => {
    const ring = new KillRing();
    ring.rotate();
    assert.strictEqual(ring.length, 0);
    assert.strictEqual(ring.peek(), undefined);
  });

  void it("keeps a single entry intact", () => {
    const ring = new KillRing();
    ring.push("only", { prepend: false });
    ring.rotate();
    assert.strictEqual(ring.length, 1);
    assert.strictEqual(ring.peek(), "only");
  });

  void it("cycles two entries and returns to the start", () => {
    const ring = new KillRing();
    ring.push("older", { prepend: false });
    ring.push("newer", { prepend: false });
    assert.strictEqual(ring.peek(), "newer");
    ring.rotate();
    assert.strictEqual(ring.length, 2);
    assert.strictEqual(ring.peek(), "older");
    ring.rotate();
    assert.strictEqual(ring.peek(), "newer");
  });
});
