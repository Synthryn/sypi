import { describe, expect, it } from "vitest";
import type { ContextView } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mount, ready } from "./harness.tsx";

describe("/compact", () => {
  it("stages one compaction with the person's instructions and says it is queued", async () => {
    const t = await mount();
    try {
      await t.run("session.compact", "keep the API names");
      expect(t.control.compactions).toEqual([{ instructions: "keep the API names" }]);
      expect(t.view.frame()).toContain("Compaction queued");
    } finally {
      await t.close();
    }
  });

  it("/compact shake stages the local shake, with any instructions after it", async () => {
    const t = await mount();
    try {
      await t.run("session.compact", "shake");
      await t.run("session.compact", "shake keep the API names");
      await t.run("session.compact", "shaker");
      expect(t.control.compactions).toEqual([
        { method: "shake" },
        { method: "shake", instructions: "keep the API names" },
        { instructions: "shaker" },
      ]);
    } finally {
      await t.close();
    }
  });

  it("withdraws a queued compaction from its button", async () => {
    const t = await mount();
    try {
      await t.run("session.compact");
      await t.view.user.press(t.view.getByRole("button", { name: "Cancel" }));
      await t.settle();
      expect(t.control.compactions).toEqual([{}, { cancel: true }]);
      expect(t.view.frame()).not.toContain("Compaction queued");
    } finally {
      await t.close();
    }
  });

  it("offers a handoff beside the queued and the consent states, in the setting's words", async () => {
    const t = await mount({ handoff: { compactLabel: "Continue elsewhere" } });
    try {
      const runs: string[] = [];
      t.actions.provide({
        id: "session.handoff",
        title: "Hand off",
        run: () => void runs.push("handoff"),
      });
      await t.run("session.compact");
      expect(t.view.frame()).toContain("Continue elsewhere");
      await t.view.user.press(t.view.getByRole("button", { name: "Continue elsewhere" }));
      await t.settle();
      expect(runs).toEqual(["handoff"]);
    } finally {
      await t.close();
    }
  });

  it("reports a refusal and does not claim anything is queued", async () => {
    const t = await mount();
    try {
      t.control.compactResult = { ok: false, reason: "no profile is open" };
      await t.run("session.compact");
      expect(t.view.frame()).toContain("Compaction did not finish: no profile is open");
      expect(t.view.frame()).not.toContain("Compaction queued");
    } finally {
      await t.close();
    }
  });

  it("refuses while a run is going", async () => {
    const t = await mount();
    try {
      await t.push({ type: "run.started", runId: "r1" });
      expect(await t.run("session.compact")).toMatchObject({ ok: false });
      expect(t.control.compactions).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it("adds no second marker when the runtime's own transcript already carries it", async () => {
    const t = await mount();
    try {
      await t.push({ type: "message.started", messageId: "compaction-req-1", role: "system" });
      t.control.report({
        ...ready("req-1", 0.2),
        phase: "committed",
        summary: "We chose SQLite.",
        replaced: 3,
      });
      await t.settle();
      expect(t.messages().filter((message) => message.role === "system")).toHaveLength(1);
    } finally {
      await t.close();
    }
  });

  it("follows the runtime's states and leaves one marker with the summary in the transcript", async () => {
    const t = await mount();
    try {
      await t.run("session.compact");
      t.control.report({ ...ready("req-1", 0.5), phase: "preparing" });
      await t.settle();
      expect(t.view.frame()).toContain("Compacting the conversation");
      const committed: ContextView = {
        ...ready("req-1", 0.2),
        phase: "committed",
        summary: "We chose SQLite.\nNext: write the migration.",
        replaced: 14,
      };
      t.control.report(committed);
      await t.settle();
      t.control.report(committed); // the runtime repeats its readback
      await t.settle();
      expect(t.view.frame()).not.toContain("Compacting the conversation");
      const markers = t.messages().filter((message) => message.role === "system");
      expect(markers).toHaveLength(1);
      expect(markers[0]?.text).toContain("Context compacted · 14 earlier records summarized");
      expect(markers[0]?.text).toContain("We chose SQLite.");
      expect(t.app.get().context).toEqual({ percent: 20, certainty: "known" });
    } finally {
      await t.close();
    }
  });

  it("shows only the marker when the summary is switched off, and the user's marker wording", async () => {
    const t = await mount({
      session: { compactShowSummary: false, compactMarker: "Squashed {count} records" },
    });
    try {
      t.control.report({
        ...ready("req-1", 0.2),
        phase: "committed",
        summary: "secret plan",
        replaced: 3,
      });
      await t.settle();
      const marker = t.messages().find((message) => message.role === "system");
      expect(marker?.text).toBe("Squashed 3 records");
    } finally {
      await t.close();
    }
  });

  it("says why a compaction failed", async () => {
    const t = await mount();
    try {
      t.control.report({
        ...ready("req-1", 0.9),
        phase: "failed",
        reason: "Summary failed, was incomplete",
      });
      await t.settle();
      expect(t.view.frame()).toContain("Compaction did not finish: Summary failed, was incomplete");
    } finally {
      await t.close();
    }
  });

  it("asks consent when the runtime's own policy does, and relays the answer", async () => {
    const t = await mount();
    try {
      let returned = 0;
      t.actions.provide({
        id: "composer.focus",
        title: "Focus the composer",
        run: () => void returned++,
      });
      t.control.report({ ...ready("req-1", 0.95), phase: "awaiting-consent" });
      await t.settle();
      expect(t.view.frame()).toContain("Compaction needs your consent");
      await t.view.user.press(t.view.getByRole("button", { name: "Not now" }));
      await t.settle();
      expect(t.control.consent).toEqual(["decline"]);
      // The pressed button is gone; typing must not land on whatever took the keys instead.
      expect(returned).toBe(1);
    } finally {
      await t.close();
    }
  });

  it("stages nothing on its own from a plain readback, however full the context", async () => {
    const t = await mount();
    try {
      t.control.report(ready("req-1", 0.99));
      await t.settle();
      expect(t.control.compactions).toEqual([]);
    } finally {
      await t.close();
    }
  });
});
