import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTING_CHANGE_CHOICES } from "../../../../../packages/protocol/src/event-contract.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../testing.tsx";
import { askFeature } from "../../../../../apps/sypi/src/features/ask/index.tsx";
import { settingChanges } from "../../../../../apps/sypi/src/features/ask/setting-change.ts";

let root = "";
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

const timeout = () => {
  const definition = SETTINGS.get("ask.timeoutSeconds");
  if (definition === undefined) throw new Error("ask.timeoutSeconds is not a setting");
  return definition;
};

async function open(withChanges = true, runtimeAccepts = true) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  root = mkdtempSync(join(tmpdir(), "sypi-setting-change-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  const settings = new Settings({ registry: SETTINGS, home });
  const answers: [string, { selected: readonly string[]; text: string } | null][] = [];
  const control = {
    answerAsk: async (
      askId: string,
      answer: { selected: readonly string[]; text: string } | null,
    ) => {
      answers.push([askId, answer]);
      return runtimeAccepts ? { ok: true as const } : { ok: false as const, reason: "unknown ask" };
    },
  } as unknown as RuntimeControl;
  const m = await mountFeature(
    askFeature({ control, changes: withChanges ? settingChanges(settings, SETTINGS) : undefined }),
    ["ask"],
    { columns: 45, rows: 60 },
  );
  m.emit({ type: "session.opened", sessionId: "s1", seq: 1, title: "Work" });
  m.client.switchSession("s1");
  let seq = 1;
  const propose = async (key: string, value: string, deadline: number | null = null) => {
    m.emit({
      type: "ask.requested",
      sessionId: "s1",
      seq: ++seq,
      askId: "q1",
      callId: "call-q1",
      mode: "single",
      question: `Change the setting ${key} to ${value}?`,
      options: [
        { label: SETTING_CHANGE_CHOICES.decline, description: null },
        { label: SETTING_CHANGE_CHOICES.session, description: null },
        { label: SETTING_CHANGE_CHOICES.save, description: null },
      ],
      recommended: [SETTING_CHANGE_CHOICES.decline],
      deadline,
      change: { key, value },
    });
    await m.settle();
  };
  const press = async (name: RegExp) => {
    await vi.advanceTimersByTimeAsync(1000);
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  return { ...m, settings, answers, propose, press };
}

describe("approving a setting change the agent proposed", () => {
  it("shows the key, today's value and where it comes from, and the proposed value, and applies nothing yet", async () => {
    const t = await open();
    try {
      await t.propose("ask.timeoutSeconds", "30");
      const frame = t.view.frame();
      for (const text of [
        "Setting change",
        "ask.timeoutSeconds",
        "Now",
        "Set by",
        "default",
        "Proposed",
        "30",
      ])
        expect(frame).toContain(text);
      const choices = Object.values(SETTING_CHANGE_CHOICES);
      expect(choices.length).toBeGreaterThan(0);
      for (const label of choices) expect(frame).toContain(label);
      expect(t.settings.get(timeout())).toBe(0);
      expect(t.answers).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it("applies it until SyPi restarts when that is chosen, then tells the agent", async () => {
    const t = await open();
    try {
      await t.propose("ask.timeoutSeconds", "30");
      await t.press(/Until SyPi restarts/u);
      expect(t.settings.get(timeout())).toBe(30);
      expect(t.settings.get(timeout(), "global")).toBeUndefined();
      expect(t.answers).toEqual([["q1", { selected: [SETTING_CHANGE_CHOICES.session], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("takes the change back when the runtime no longer waits for the answer", async () => {
    const t = await open(true, false);
    try {
      await t.propose("ask.timeoutSeconds", "30");
      await t.press(/Until SyPi restarts/u);
      expect(t.settings.get(timeout())).toBe(0);
      expect(t.settings.get(timeout(), "live")).toBeUndefined();
    } finally {
      await t.view.unmount();
    }
  });

  it("shows why when the person approves after the question timed out, and applies nothing", async () => {
    const t = await open();
    try {
      await t.propose("ask.timeoutSeconds", "30", Date.now() + 1500);
      await vi.advanceTimersByTimeAsync(1600);
      await t.press(/Until SyPi restarts/u);
      expect(t.view.frame().replace(/[\s│▐▌]+/gu, " ")).toContain("question already timed out");
      expect(t.settings.get(timeout())).toBe(0);
      expect(t.answers).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it("saves it to the user's settings when that is chosen", async () => {
    const t = await open();
    try {
      await t.propose("ask.timeoutSeconds", "45");
      await t.press(/Save to my settings/u);
      expect(t.settings.get(timeout(), "global")).toBe(45);
      expect(t.answers).toEqual([["q1", { selected: [SETTING_CHANGE_CHOICES.save], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("changes nothing when declined", async () => {
    const t = await open();
    try {
      await t.propose("ask.timeoutSeconds", "30");
      await t.press(/Decline/u);
      expect(t.settings.get(timeout())).toBe(0);
      expect(t.answers).toEqual([["q1", { selected: [SETTING_CHANGE_CHOICES.decline], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("declines for the person, with the reason, what the client's own registry refuses", async () => {
    for (const [key, value, why] of [
      ["approvals.unattendedMinutes", "0", /approval, grant or protection/u],
      ["addresses.modelWrites", "allowed", /approval, grant or protection/u],
      ["ask.timeoutSeconds", "soon", /ask\.timeoutSeconds/u],
      ["no.such.setting", "1", /not a setting/u],
    ] as const) {
      const t = await open();
      try {
        await t.propose(key, value);
        await t.settle();
        expect(t.answers).toHaveLength(1);
        expect(t.answers[0]?.[1]?.selected).toEqual([SETTING_CHANGE_CHOICES.decline]);
        expect(t.answers[0]?.[1]?.text).toMatch(why);
        expect(t.settings.get(timeout())).toBe(0);
      } finally {
        await t.view.unmount();
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("leaves a proposal to another window when this client cannot apply changes", async () => {
    const t = await open(false);
    try {
      await t.propose("ask.timeoutSeconds", "30");
      await t.settle();
      expect(t.answers).toEqual([]);
      await t.press(/Until SyPi restarts/u);
      expect(t.answers).toEqual([]);
      expect(t.settings.get(timeout())).toBe(0);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("what a proposal may be before the person is asked", () => {
  const registryChanges = () => {
    root = mkdtempSync(join(tmpdir(), "sypi-setting-change-"));
    const home = join(root, "home");
    mkdirSync(join(home, "config"), { recursive: true });
    const settings = new Settings({ registry: SETTINGS, home });
    return { settings, changes: settingChanges(settings, SETTINGS) };
  };

  it("takes a structured setting as one line of JSON and refuses text that is not", () => {
    const { settings, changes } = registryChanges();
    const models = SETTINGS.get("edits.modelFormats");
    if (models === undefined) throw new Error("edits.modelFormats is not a setting");
    const good = { key: "edits.modelFormats", value: '{"kimi":"whole"}' };
    expect(changes.inspect(good)).toMatchObject({
      ok: true,
      allowed: expect.stringContaining("JSON"),
    });
    expect(changes.apply(good, "session")).toMatchObject({ ok: true });
    expect(settings.get(models)).toEqual({ kimi: "whole" });
    expect(changes.inspect({ key: "edits.modelFormats", value: "kimi=whole" })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("JSON") as string,
    });
    expect(changes.inspect({ key: "edits.modelFormats", value: '{"kimi":"bogus"}' })).toMatchObject(
      { ok: false },
    );
  });

  it("offers only saving for a setting that waits for a restart, before any card", () => {
    const { settings, changes } = registryChanges();
    const heartbeat = { key: "runtime.toolHeartbeatMs", value: "500" };
    expect(changes.inspect(heartbeat)).toMatchObject({
      ok: true,
      restart: true,
      session: false,
      save: true,
    });
    expect(changes.apply(heartbeat, "session")).toMatchObject({ ok: false });
    expect(changes.apply(heartbeat, "saved")).toMatchObject({ ok: true });
    const heartbeatSetting = SETTINGS.get("runtime.toolHeartbeatMs");
    if (heartbeatSetting === undefined) throw new Error("runtime.toolHeartbeatMs is not a setting");
    expect(settings.get(heartbeatSetting, "global")).toBe(500);
  });
});

describe("the card of a setting that waits for a restart", () => {
  it("offers no session choice and says the change applies after a restart", async () => {
    const t = await open();
    try {
      await t.propose("runtime.toolHeartbeatMs", "500");
      const frame = t.view.frame().replace(/[\s│]+/gu, " ");
      expect(frame).toContain("Save to my settings");
      expect(frame).not.toContain("Until SyPi restarts");
      expect(frame).toContain("Applies after SyPi restarts");
      expect(frame).toContain("integer 0 to 3600000");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("undoing an applied setting change", () => {
  it("leaves a value the person set since, and restores otherwise", () => {
    root = mkdtempSync(join(tmpdir(), "sypi-setting-change-"));
    const home = join(root, "home");
    mkdirSync(join(home, "config"), { recursive: true });
    const settings = new Settings({ registry: SETTINGS, home });
    const changes = settingChanges(settings, SETTINGS);
    const change = { key: "ask.timeoutSeconds", value: "30" };
    const first = changes.apply(change, "session");
    if (!first.ok) throw new Error(first.reason);
    settings.set(timeout(), 50, "live");
    first.undo();
    expect(settings.get(timeout())).toBe(50);
    const second = changes.apply(change, "session");
    if (!second.ok) throw new Error(second.reason);
    second.undo();
    expect(settings.get(timeout(), "live")).toBe(50);
  });
});
