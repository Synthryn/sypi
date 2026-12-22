import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, afterAll } from "vitest";
import { runUnpack } from "../../../../apps/sypi/src/cli/pack.ts";
import type { Io } from "../../../../apps/sypi/src/cli/shared-io.ts";
import type { PackControl } from "../../../../apps/sypi/src/runtime/pack-control.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const work = realpathSync(mkdtempSync(join(tmpdir(), "sypi-cli-pack-")));
temporaryRoots.push(work);

function harness(answer: string, cwd = process.cwd()) {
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
    importHistory: () => Promise.reject(new Error("unused")),
    inspect: (path) => {
      calls.push(`inspect ${path}`);
      return Promise.resolve({ ok: true, value: summary });
    },
    unpack: (path) => {
      calls.push(`unpack ${path}`);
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
    cwd,
    ask: () => Promise.resolve(answer),
    interactive: true,
    models: () => Promise.reject(new Error("unused")),
    packs: () => Promise.resolve({ control, close: () => Promise.resolve() }),
  };
  return { io, calls, out };
}

it("imports nothing when the import is declined", async () => {
  const declined = harness("n", work);
  expect(await runUnpack(["pack.tar"], declined.io)).toBe(0);
  expect(declined.calls).toEqual([`inspect ${work}/pack.tar`]);
  const accepted = harness("y", work);
  expect(await runUnpack(["pack.tar"], accepted.io)).toBe(0);
  expect(accepted.calls).toEqual([`inspect ${work}/pack.tar`, `unpack ${work}/pack.tar`]);
});

it("takes a relative path from the caller's folder and leaves an absolute one", async () => {
  const run = harness("y", work);
  expect(await runUnpack(["/elsewhere/a.tar"], run.io)).toBe(0);
  expect(run.calls).toEqual(["inspect /elsewhere/a.tar", "unpack /elsewhere/a.tar"]);
});
