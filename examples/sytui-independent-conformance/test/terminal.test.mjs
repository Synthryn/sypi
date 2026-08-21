import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { createShellTerminal } from "../dist/demo.js";

class FakeInput extends EventEmitter {
  isRaw = false;
  isTTY = true;
  rawModeCalls = [];
  resumeCalls = 0;
  pauseCalls = 0;

  pause() {
    this.pauseCalls += 1;
    return this;
  }

  resume() {
    this.resumeCalls += 1;
    return this;
  }

  setRawMode(enabled) {
    this.isRaw = enabled;
    this.rawModeCalls.push(enabled);
    return this;
  }
}

class FakeOutput extends EventEmitter {
  columns = 80;
  rows = 24;
  writes = [];

  write(bytes) {
    this.writes.push(...bytes);
    return true;
  }
}

function waitFor(predicate) {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(
      () => reject(new Error("timed out waiting for terminal app")),
      2_000,
    );
    const check = () => {
      if (predicate()) {
        clearTimeout(deadline);
        resolve();
        return;
      }
      setImmediate(check);
    };
    check();
  });
}

test("runs the authored shell through stdio, parser, host, and frame writer", async () => {
  const input = new FakeInput();
  const output = new FakeOutput();
  const terminal = createShellTerminal({
    clock: { now: () => 1 },
    input,
    output,
    rawMode: true,
  });
  const running = terminal.app.run();

  await waitFor(() => terminal.app.snapshot.state === "active");
  assert.equal(terminal.app.snapshot.framesWritten, 1);
  assert.equal(input.isRaw, true);
  assert.ok(output.writes.length > 0);

  input.emit("data", "\t");
  await waitFor(() => terminal.app.snapshot.framesWritten === 2);
  assert.equal(terminal.shell.snapshot().tabIndex, 1);

  output.emit("resize", { columns: 40, rows: 12 });
  await waitFor(() => terminal.app.snapshot.framesWritten === 3);
  assert.deepEqual(terminal.shell.snapshot().viewport, { columns: 40, rows: 12 });

  input.emit("end");
  const receipt = await running;
  assert.equal(receipt.outcome, "eof");
  assert.equal(terminal.app.snapshot.state, "closed");
  assert.deepEqual(input.rawModeCalls, [true, false]);
  assert.equal(input.listenerCount("data"), 0);
  assert.ok(output.writes.length > 1);
});
