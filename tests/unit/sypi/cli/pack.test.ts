import { expect, it } from "vitest";
import { runUnpack } from "../../../../apps/sypi/src/cli/pack.ts";
import type { Io } from "../../../../apps/sypi/src/cli/shared-io.ts";
import type { PackControl } from "../../../../apps/sypi/src/runtime/pack-control.ts";

function harness(answer: string) {
  const calls: string[] = [];
  const out: string[] = [];
  const summary = {
    sourceSessionId: "s",
    title: "T",
    profile: "P",
    createdAt: "now",
    messages: 2,
    files: [],
    exists: false,
  };
  const control: PackControl = {
    pack: () => Promise.reject(new Error("unused")),
    inspect: () => {
      calls.push("inspect");
      return Promise.resolve({ ok: true, value: summary });
    },
    unpack: () => {
      calls.push("unpack");
      return Promise.resolve({
        ok: true,
        value: { ...summary, imported: { sessionId: "new", folder: null } },
      });
    },
  };
  const io: Io = {
    out: (text) => void out.push(text),
    err: (text) => void out.push(text),
    env: { SYPI_HOME: "/nonexistent-sypi-home" },
    cwd: process.cwd(),
    ask: () => Promise.resolve(answer),
    interactive: true,
    models: () => Promise.reject(new Error("unused")),
    packs: () => Promise.resolve({ control, close: () => Promise.resolve() }),
  };
  return { io, calls, out };
}

it("imports nothing when the import is declined", async () => {
  const declined = harness("n");
  expect(await runUnpack(["pack.tar"], declined.io)).toBe(0);
  expect(declined.calls).toEqual(["inspect"]);
  const accepted = harness("y");
  expect(await runUnpack(["pack.tar"], accepted.io)).toBe(0);
  expect(accepted.calls).toEqual(["inspect", "unpack"]);
});
