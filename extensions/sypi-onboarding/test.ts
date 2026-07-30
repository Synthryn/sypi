import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Fg } from "../../core/card.ts";
import { activeProfile, getProfileField, readProfile, writeProfile } from "../../core/profile.ts";
import { settingsPath, sypiHome } from "../../core/paths.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import onboarding from "./index.ts";
import { introScreen, isFreedomChoice, profileRows, SHELF_ROW, shelfRows } from "./flow.ts";
import {
  appendInstalls,
  diagnosticsStatePath,
  markOnboarded,
  onboardingCompleted,
  recordTelemetryAnswer,
  shelfEntries,
} from "./state.ts";

const identityFg: Fg = (_role, text) => text;

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

async function setup(): Promise<Harness> {
  const h = createHarness();
  writeProfile({ name: "personal", description: "your own machine" });
  writeProfile({ name: "work", description: "someone else's codebase" });
  await h.load(onboarding);
  return h;
}

function seedShelfIndex(entries: unknown[]): void {
  mkdirSync(join(sypiHome(), "ext"), { recursive: true });
  writeFileSync(
    join(sypiHome(), "ext", "index.json"),
    `${JSON.stringify({ version: 1, extensions: entries }, null, 2)}\n`,
  );
}

describe("sypi-onboarding first run", () => {
  it("leaves the diagnostics fields it does not know about alone", async () => {
    await setup();
    // The consent write validates against a four-field view of a file the
    // diagnostics domain owns ten fields of, so everything it does not name
    // survives only because the schema admits unknown keys and the mutator
    // spreads what it read. Tightening that schema would silently discard a
    // user's install id and their persisted limiter state, which is why this
    // asserts the untouched fields rather than only the written ones.
    writeFileSync(
      diagnosticsStatePath(),
      JSON.stringify({
        version: 1,
        installId: "8f14e45f-ea8f-4a2b-9c1d-2b3c4d5e6f70",
        tokens: 7,
        tokensAt: 1000,
        failures: 2,
        cooloffUntil: 4242,
      }),
    );

    recordTelemetryAnswer("granted", 5000);

    const state = readJson(diagnosticsStatePath());
    expect(state["consent"]).toBe("granted");
    expect(state["consentSource"]).toBe("prompt");
    expect(state["askedAt"]).toBe(5000);
    expect(state["installId"]).toBe("8f14e45f-ea8f-4a2b-9c1d-2b3c4d5e6f70");
    expect(state["tokens"]).toBe(7);
    expect(state["tokensAt"]).toBe(1000);
    expect(state["failures"]).toBe(2);
    expect(state["cooloffUntil"]).toBe(4242);
  });

  it("walks all four screens and writes every answer", async () => {
    const h = await setup();
    seedShelfIndex([
      {
        name: "extra",
        extension: "sypi-extra",
        summary: "an optional thing",
        extensionApi: ">=0.1",
        source: { kind: "remote", spec: "npm:test-extra" },
      },
    ]);
    h.queueCustom("continue"); // intro
    h.queueCustom("autopilot"); // freedom
    h.queueCustom(SHELF_ROW); // open the shelf
    h.queueCustom("npm:test-extra"); // toggle one extra on
    h.queueCustom(undefined); // close the shelf
    h.queueCustom("work"); // profile choice
    h.queueCustom("granted"); // telemetry
    await h.emit("session_start", {});

    expect(onboardingCompleted()).toBe(true);
    expect(activeProfile()).toBe("work");
    const work = readProfile("work");
    expect(work).toBeDefined();
    expect(work === undefined ? undefined : getProfileField(work, "approval.posture")).toBe(
      "autopilot",
    );
    const settings = readJson(settingsPath());
    expect(settings["packages"]).toEqual(["npm:test-extra"]);
    const diagnostics = readJson(diagnosticsStatePath());
    expect(diagnostics["consent"]).toBe("granted");
    expect(diagnostics["consentSource"]).toBe("prompt");
    expect(typeof diagnostics["askedAt"]).toBe("number");
    expect(h.notifications.some((n) => n.message.includes("setup complete"))).toBe(true);
    expect(h.notifications.some((n) => n.message.includes("type / to see every command"))).toBe(
      true,
    );
  });

  it("skips on the first escape, marks the run, and changes nothing", async () => {
    const h = await setup();
    await h.emit("session_start", {}); // empty custom queue = esc everywhere

    expect(onboardingCompleted()).toBe(true);
    expect(activeProfile()).toBe("personal");
    expect(existsSync(diagnosticsStatePath())).toBe(false);
    expect(h.notifications.some((n) => n.message.includes("setup skipped"))).toBe(true);
  });

  it("never asks twice: a completed marker makes session start silent", async () => {
    const h = await setup();
    markOnboarded(123);
    await h.emit("session_start", {});
    expect(h.notifications).toEqual([]);
  });

  it("leaves the ask owed when there is no UI", async () => {
    const h = await setup();
    h.hasUI = false;
    await h.emit("session_start", {});
    expect(onboardingCompleted()).toBe(false);
    expect(h.notifications).toEqual([]);
  });

  it("treats telemetry escape as no answer: consent stays owed", async () => {
    const h = await setup();
    h.queueCustom("continue");
    h.queueCustom("suggest");
    h.queueCustom("personal");
    await h.emit("session_start", {}); // telemetry screen escapes on the empty queue

    expect(onboardingCompleted()).toBe(true);
    expect(existsSync(diagnosticsStatePath())).toBe(false);
    const personal = readProfile("personal");
    expect(personal === undefined ? undefined : getProfileField(personal, "approval.posture")).toBe(
      "suggest",
    );
    expect(h.notifications.some((n) => n.message.includes("setup complete"))).toBe(true);
  });

  it("skips rather than guessing when the freedom answer is not a posture", async () => {
    const h = await setup();
    h.queueCustom("continue");
    h.queueCustom("bogus");
    await h.emit("session_start", {});
    expect(onboardingCompleted()).toBe(true);
    expect(h.notifications.some((n) => n.message.includes("setup skipped"))).toBe(true);
  });
});

describe("intro screen", () => {
  it("is already settled at motion level none and continues on any key", () => {
    createHarness();
    const results: string[] = [];
    const component = introScreen({
      level: "none",
      fg: identityFg,
      done: (result) => results.push(result),
      requestRender: () => {},
      now: () => 1_000,
    });
    expect(component.render(40)[0]).toContain("sypi");
    component.handleInput?.("x");
    expect(results).toEqual(["continue"]);
    component.dispose?.();
  });

  it("settles on the first key mid-reveal, continues on the second, skips on esc", () => {
    createHarness();
    const results: string[] = [];
    let repaints = 0;
    const component = introScreen({
      level: "full",
      fg: identityFg,
      done: (result) => results.push(result),
      requestRender: () => {
        repaints += 1;
      },
      now: () => 1_000, // frozen clock: the reveal never advances on its own
    });
    try {
      component.handleInput?.("x"); // settles, does not continue
      expect(results).toEqual([]);
      expect(repaints).toBeGreaterThan(0);
      component.handleInput?.("x");
      expect(results).toEqual(["continue"]);
    } finally {
      component.dispose?.();
    }
  });

  it("skips setup on escape", () => {
    createHarness();
    const results: string[] = [];
    const component = introScreen({
      level: "none",
      fg: identityFg,
      done: (result) => results.push(result),
      requestRender: () => {},
      now: () => 1_000,
    });
    component.handleInput?.("\x1b");
    expect(results).toEqual(["skip"]);
    component.dispose?.();
  });
});

describe("screen rows", () => {
  it("offers the active default when no profile is on disk yet", () => {
    createHarness();
    const rows = profileRows([], "personal", 0);
    expect(rows[0]?.label).toBe("personal *");
    expect(rows.at(-1)?.value).toBe(SHELF_ROW);
  });

  it("marks the active profile and counts shelf picks", () => {
    createHarness();
    writeProfile({ name: "personal", description: "your own machine" });
    writeProfile({ name: "work" });
    const rows = profileRows(["personal", "work"], "personal", 2);
    expect(rows[0]?.label).toBe("personal *");
    expect(rows[0]?.description).toBe("your own machine");
    expect(rows[1]?.description).toBe("(no details)");
    expect(rows.at(-1)?.description).toBe("2 picked to install");
  });

  it("labels shelf rows by whether they are picked", () => {
    const entries = [{ name: "extra", summary: "an optional thing", source: "npm:test-extra" }];
    expect(shelfRows(entries, new Set())[0]?.label).toBe("skip  extra");
    expect(shelfRows(entries, new Set(["npm:test-extra"]))[0]?.label).toBe("install  extra");
  });

  it("accepts only the three postures", () => {
    expect(isFreedomChoice("suggest")).toBe(true);
    expect(isFreedomChoice("copilot")).toBe(true);
    expect(isFreedomChoice("autopilot")).toBe(true);
    expect(isFreedomChoice("yolo")).toBe(false);
  });
});

describe("state writes", () => {
  it("reads the seeded shelf index and resolves remote sources", () => {
    createHarness();
    seedShelfIndex([
      {
        name: "extra",
        extension: "sypi-extra",
        summary: "an optional thing",
        extensionApi: ">=0.1",
        source: { kind: "remote", spec: "npm:test-extra" },
      },
    ]);
    expect(shelfEntries()).toEqual([
      { name: "extra", summary: "an optional thing", source: "npm:test-extra" },
    ]);
  });

  it("does not offer checkout-relative shelf entries or write their paths", () => {
    createHarness();
    seedShelfIndex([
      {
        name: "checkout-extra",
        extension: "sypi-checkout-extra",
        summary: "only available from a checkout",
        extensionApi: ">=0.1",
        source: { kind: "bundled", path: "extensions/sypi-checkout-extra" },
      },
      {
        name: "published-extra",
        extension: "sypi-published-extra",
        summary: "available to this build",
        extensionApi: ">=0.1",
        source: { kind: "remote", spec: "npm:sypi-published-extra@0.2.0" },
      },
    ]);
    expect(shelfEntries()).toEqual([
      {
        name: "published-extra",
        summary: "available to this build",
        source: "npm:sypi-published-extra@0.2.0",
      },
    ]);
    expect(appendInstalls(shelfEntries().map((entry) => entry.source))).toBe("written");
    expect(readJson(settingsPath())["packages"]).toEqual(["npm:sypi-published-extra@0.2.0"]);
  });

  it("reads an absent or malformed shelf index as empty", () => {
    createHarness();
    expect(shelfEntries()).toEqual([]);
    mkdirSync(join(sypiHome(), "ext"), { recursive: true });
    writeFileSync(join(sypiHome(), "ext", "index.json"), "{ not json");
    expect(shelfEntries()).toEqual([]);
  });

  it("appends installs, dedupes, and preserves the rest of settings", () => {
    createHarness();
    writeFileSync(settingsPath(), `${JSON.stringify({ theme: "dark" })}\n`);
    expect(appendInstalls(["npm:a", "npm:b"])).toBe("written");
    expect(appendInstalls(["npm:a"])).toBe("unchanged");
    const settings = readJson(settingsPath());
    expect(settings["packages"]).toEqual(["npm:a", "npm:b"]);
    expect(settings["theme"]).toBe("dark");
  });

  it("refuses to write over unreadable settings", () => {
    createHarness();
    writeFileSync(settingsPath(), "{ not json");
    expect(appendInstalls(["npm:a"])).toBe("unreadable");
    expect(readFileSync(settingsPath(), "utf8")).toBe("{ not json");
  });

  it("records consent without touching the diagnostics file's other fields", () => {
    createHarness();
    mkdirSync(sypiHome(), { recursive: true });
    writeFileSync(diagnosticsStatePath(), `${JSON.stringify({ version: 1, installId: "abc" })}\n`);
    recordTelemetryAnswer("denied", 5);
    const first = readJson(diagnosticsStatePath());
    expect(first["installId"]).toBe("abc");
    expect(first["consent"]).toBe("denied");
    expect(first["consentSource"]).toBe("prompt");
    expect(first["askedAt"]).toBe(5);
    recordTelemetryAnswer("granted", 9);
    const second = readJson(diagnosticsStatePath());
    expect(second["consent"]).toBe("granted");
    expect(second["askedAt"]).toBe(5); // the first ask's moment is the ask of record
  });
});
