import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  recapFeature,
  recapText,
} from "../../../../../apps/sypi/src/features/session-commands/recap.ts";
import {
  lastSessionIn,
  resumeLastSession,
} from "../../../../../apps/sypi/src/features/session-commands/resume-last.ts";
import type { LibrarySession } from "../../../../../apps/sypi/src/runtime/control.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

const MINUTE = 60_000;
const NOW = 10_000_000_000;

function setup(
  settings: Record<string, Record<string, unknown>>,
  atMinutesAgo: number | undefined,
) {
  const client = createClientStore({ schedule: () => () => undefined });
  const config = createStore(testConfig(settings));
  const book =
    atMinutesAgo === undefined
      ? undefined
      : JSON.stringify({ old: { workspace: "/w", messages: 2, at: NOW - atMinutesAgo * MINUTE } });
  const uninstall = recapFeature({
    now: () => NOW,
    storage: { read: () => book, write: () => undefined },
  }).install({
    slots: createSlotRegistry(),
    client,
    app: createAppStore({ themeId: "synthryn", runtime: { profile: "Work", workspace: "/w" } }),
    config,
    actions: createActionRegistry(),
  });
  let seq = 0;
  const push = (event: Record<string, unknown>) =>
    client.push({ ...event, sessionId: "old", seq: ++seq } as never);
  push({ type: "session.opened", title: "Old" });
  push({ type: "message.started", messageId: "u1", role: "user" });
  push({
    type: "block.delta",
    messageId: "u1",
    blockId: "u1:t",
    kind: "text",
    text: "Fix the parser\nplease",
  });
  push({ type: "message.started", messageId: "a1", role: "assistant" });
  push({
    type: "block.delta",
    messageId: "a1",
    blockId: "a1:t",
    kind: "text",
    text: "Done, the parser handles quotes.",
  });
  client.flush();
  const systemTexts = () => {
    client.flush();
    const state = client.get();
    return (state.entities.sessions["old"]?.messageIds ?? [])
      .filter((id) => state.entities.messages[id]?.role === "system")
      .map((id) => state.entities.blocks[`${id}:text`]?.text);
  };
  return { client, systemTexts, uninstall };
}

describe("recap on resume", () => {
  it("posts how long you were away, the last request and the last reply", () => {
    const t = setup({ session: { recapOnResume: true, recapAfterMinutes: 30 } }, 90);
    t.client.switchSession("old");
    expect(t.systemTexts()).toEqual([
      "Welcome back \u2014 away 2 h.\nYou last asked: Fix the parser\nLast reply: Done, the parser handles quotes.",
    ]);
    t.uninstall();
  });

  it("stays quiet when off, when away for less than the threshold, or never seen", () => {
    for (const [settings, ago] of [
      [{ session: { recapOnResume: false } }, 90],
      [{ session: { recapOnResume: true, recapAfterMinutes: 120 } }, 90],
      [{ session: { recapOnResume: true } }, undefined],
    ] as const) {
      const t = setup(settings, ago);
      t.client.switchSession("old");
      expect(t.systemTexts()).toEqual([]);
      t.uninstall();
    }
  });

  it("drops a template line whose value is unknown", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    expect(recapText(client.get(), "none", 5 * MINUTE, "Away {away}\nAsked: {request}")).toBe(
      "Away 5 min",
    );
  });
});

const entry = (id: string, sequence: string, archived = false): LibrarySession => ({
  id,
  title: null,
  pinned: false,
  archived,
  profileId: null,
  sequence,
  revision: "1",
});

describe("resume last session", () => {
  const book = {
    a: { workspace: "/w", messages: 1, title: undefined, at: 1 },
    b: { workspace: "/w", messages: 1, title: undefined, at: 1 },
    c: { workspace: "/other", messages: 1, title: undefined, at: 1 },
    d: { workspace: "/w", messages: 1, title: undefined, at: 1 },
  };

  it("picks the newest unarchived session that ran in this workspace", () => {
    const listed = [
      entry("a", "5"),
      entry("b", "9"),
      entry("c", "20"),
      entry("d", "30", true),
      entry("e", "40"),
    ];
    expect(lastSessionIn(listed, book, "/w")?.id).toBe("b");
    expect(lastSessionIn(listed, book, "/nowhere")).toBeUndefined();
  });

  it("takes every session with a recorded folder, as the runtime lists only this folder's, but no private one", () => {
    const listed = [
      { ...entry("printed", "50"), workspace: "/link/to/w" },
      { ...entry("b", "60"), workspace: "/w", private: true as const },
      entry("unrecorded", "80"),
    ];
    expect(lastSessionIn(listed, book, "/w")?.id).toBe("printed");
    expect(lastSessionIn([...listed, entry("a", "55")], book, "/w")?.id).toBe("a");
  });

  it("opens it only when the setting is on, and starts a new session when the switch fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-resume-"));
    try {
      writeFileSync(join(dir, "home-activity.json"), JSON.stringify(book));
      const resumed: string[] = [];
      let refuse = false;
      const opened = {
        sessionId: "fresh",
        control: {
          newSession: () => Promise.resolve({ ok: true as const, sessionId: "new" }),
          library: {
            list: () => Promise.resolve([entry("a", "5"), entry("b", "9")]),
            resume: (target: { id: string }) => {
              resumed.push(target.id);
              return Promise.resolve(
                refuse
                  ? { ok: false as const, reason: "busy" }
                  : { ok: true as const, sessionId: target.id },
              );
            },
          },
        },
      } as unknown as Parameters<typeof resumeLastSession>[0];
      const problems: string[] = [];
      const diagnostics = { report: (problem: string) => void problems.push(problem) };
      const where = { home: dir, workspace: "/w" };
      const off = createStore(testConfig({}));
      const on = createStore(testConfig({ launch: { resumeLast: true } }));
      expect(await resumeLastSession(opened, where, off, diagnostics)).toBe("fresh");
      expect(resumed).toEqual([]);
      expect(await resumeLastSession(opened, where, on, diagnostics)).toBe("b");
      refuse = true;
      expect(await resumeLastSession(opened, where, on, diagnostics)).toBe("new");
      expect(problems).toEqual(["could not resume the last session: Error: busy"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
