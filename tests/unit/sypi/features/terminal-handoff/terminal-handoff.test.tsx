import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  terminalHandoffFeature,
  type WithTerminal,
} from "../../../../../apps/sypi/src/features/terminal-handoff/index.tsx";
import type { HistoryControl, HistoryEntry } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../testing.tsx";

const S = "s1";
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sypi-handoff-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An editor that records the file it was given and that file's text, then ends with `code`. */
function editor(code: number): string {
  const path = join(dir, "editor");
  writeFileSync(
    path,
    `#!/bin/sh\nprintf %s "$1" > '${dir}/name'\ncat "$1" > '${dir}/seen'\nexit ${code}\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** Saved history in pages of one entry, newest page first, as the runtime serves it. */
function saved(entries: readonly HistoryEntry[], failAt = -1): HistoryControl {
  const newestFirst = entries.toReversed();
  return {
    owner: () => "owner",
    page: (cursor) => {
      const at = Number(cursor ?? 0);
      const entry = newestFirst[at];
      if (at === failAt || entry === undefined) return Promise.reject(new Error("gone"));
      const next = at + 1 < newestFirst.length ? String(at + 1) : null;
      return Promise.resolve({ cursor: String(at), next, entries: [entry] });
    },
  };
}

async function mount(
  options: {
    readonly history?: HistoryControl;
    readonly env?: Record<string, string>;
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly handoff?: WithTerminal | null;
    readonly empty?: boolean;
  } = {},
) {
  const written: { text: string; away: boolean }[] = [];
  let away = false;
  const handoff: WithTerminal = async (work) => {
    away = true;
    try {
      return await work();
    } finally {
      away = false;
    }
  };
  const m = await mountFeature(
    terminalHandoffFeature({
      control: { history: options.history },
      useHandoff: () => (options.handoff === null ? undefined : (options.handoff ?? handoff)),
      write: (text) => written.push({ text, away }),
      env: options.env ?? {},
    }),
    ["palette"],
    { workspace: dir, ...(options.settings === undefined ? {} : { settings: options.settings }) },
  );
  m.emit({ sessionId: S, seq: 1, type: "session.opened", title: "T" });
  if (options.empty !== true)
    m.emit(
      { sessionId: S, seq: 2, type: "message.started", messageId: "u", role: "user" },
      { sessionId: S, seq: 3, type: "block.delta", messageId: "u", blockId: "ub", text: "now" },
      { sessionId: S, seq: 4, type: "message.started", messageId: "a", role: "assistant" },
      { sessionId: S, seq: 5, type: "block.delta", messageId: "a", blockId: "ab", text: "Done." },
    );
  m.client.switchSession(S);
  await m.settle();
  return { ...m, written };
}

const OLDER: readonly HistoryEntry[] = [
  { id: "h1", role: "user", text: "first" },
  { id: "h2", role: "assistant", text: "Second." },
];

describe("/scrollback", () => {
  it("writes the saved and the shown messages, in order, while the terminal is handed over", async () => {
    const m = await mount({ history: saved(OLDER) });
    expect(await m.actions.run("session.scrollback")).toMatchObject({ ok: true });
    expect(m.written).toEqual([{ text: "\n> first\n\nSecond.\n\n> now\n\nDone.\n", away: true }]);
  });

  it("says so when the earlier messages cannot be read", async () => {
    const m = await mount({ history: saved(OLDER, 1) });
    await m.actions.run("session.scrollback");
    expect(m.written[0]?.text).toBe(
      "\n(earlier messages could not be read and are missing here)\n\nSecond.\n\n> now\n\nDone.\n",
    );
  });

  it("writes nothing of a private session or an empty one", async () => {
    const hidden = await mount({ settings: { session: { private: true } } });
    expect(await hidden.actions.run("session.scrollback")).toMatchObject({ ok: false });
    const empty = await mount({ empty: true });
    expect(await empty.actions.run("session.scrollback")).toMatchObject({ ok: false });
    expect([...hidden.written, ...empty.written]).toEqual([]);
  });

  it("reports why the terminal could not be handed over", async () => {
    const m = await mount({ handoff: () => Promise.reject(new Error("already handed over")) });
    expect(await m.actions.run("session.scrollback")).toEqual({
      ok: false,
      reason: "already handed over",
    });
  });
});

describe("/open-in-editor", () => {
  it("shows the editor the whole conversation and deletes the file afterwards", async () => {
    const m = await mount({ history: saved(OLDER), env: { EDITOR: editor(0) } });
    expect(await m.actions.run("session.openInEditor")).toEqual({ ok: true });
    expect(readFileSync(join(dir, "seen"), "utf8")).toBe("> first\n\nSecond.\n\n> now\n\nDone.\n");
    expect(existsSync(readFileSync(join(dir, "name"), "utf8"))).toBe(false);
  });

  it("deletes the file and says so when the editor fails", async () => {
    const program = editor(3);
    const m = await mount({ env: { EDITOR: program } });
    expect(await m.actions.run("session.openInEditor")).toEqual({
      ok: false,
      reason: `${program} ended with exit code 3.`,
    });
    expect(existsSync(readFileSync(join(dir, "name"), "utf8"))).toBe(false);
  });

  it("asks for an editor when none is set", async () => {
    const m = await mount();
    expect(await m.actions.run("session.openInEditor")).toEqual({
      ok: false,
      reason: "Set $VISUAL or $EDITOR to edit the conversation in an editor.",
    });
  });
});

it("offers neither command when SyTUI cannot hand the terminal over", async () => {
  const m = await mount({ handoff: null });
  expect(m.actions.get("session.scrollback")).toBeUndefined();
  expect(m.actions.get("session.openInEditor")).toBeUndefined();
});
