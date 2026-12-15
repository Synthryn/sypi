import { describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

const FOUR =
  "Explain this codebase | Find and fix a bug | Write tests for a module | Review my recent changes";
const open = (
  settings: Record<string, Record<string, unknown>> = { emptyState: { suggestions: FOUR } },
) => mountFeature(transcriptFeature, ["transcript"], { settings });

describe("empty transcript", () => {
  it("offers no suggestions until the settings name some", async () => {
    const t = await open({});
    expect(t.view.frame()).toContain("Welcome to SyPi");
    expect(t.view.frame()).not.toContain("Explain this codebase");
  });

  it("welcomes with the heading, the empty label, suggestions and key hints", async () => {
    const t = await open();
    const frame = t.view.frame();
    expect(frame).toContain("Welcome to SyPi");
    expect(frame).toContain("Nothing here yet. Start a conversation below.");
    expect(frame).toContain("Explain this codebase");
    expect(frame).toContain("palette");
  });

  it("offers a model button until the runtime reports a model, then names the model", async () => {
    const t = await open();
    expect(t.view.frame()).toContain("Choose a model");
    t.app.set((s) => ({
      ...s,
      runtime: { profile: "Default", workspace: "/w", model: "alpha-1" },
    }));
    await t.settle();
    expect(t.view.frame()).toContain("Model: alpha-1");
    expect(t.view.frame()).not.toContain("Choose a model");
  });

  it("the model button opens the model picker action", async () => {
    const picked: string[] = [];
    const t = await mountFeature(transcriptFeature, ["transcript"], {
      settings: { emptyState: { suggestions: FOUR } },
      before: ({ actions }) =>
        actions.register({
          id: "model.pick",
          title: "Choose model",
          run: () => void picked.push("x"),
        }),
    });
    await t.view.user.press(t.view.getByText("Choose a model"));
    expect(picked).toEqual(["x"]);
  });

  it("choosing a suggestion fills the composer draft instead of sending it", async () => {
    const focused: string[] = [];
    const t = await mountFeature(transcriptFeature, ["transcript"], {
      settings: { emptyState: { suggestions: FOUR } },
      before: ({ actions }) =>
        actions.register({
          id: "composer.focus",
          title: "Focus",
          run: () => void focused.push("x"),
        }),
    });
    t.client.switchSession("s1");
    t.client.flush();
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Find and fix a bug" }));
    expect(selectDraft(t.client.get(), "s1")).toBe("Find and fix a bug");
    expect(Object.keys(t.client.get().entities.messages)).toEqual([]);
    expect(focused).toEqual(["x"]);
  });

  it("the key hints name the keys bound to the header and sidebar actions, rebinds included", async () => {
    const t = await open();
    const shipped = t.view.frame();
    // The test terminal has no enhanced key reporting, so the hint names the key it can send.
    expect(shipped).toContain("▐ctrl+s▌ settings");
    expect(shipped).toContain("▐ctrl+b▌ sidebar");
    t.config.set({
      ...t.config.get(),
      actions: { keymap: { "settings.open": { keys: ["alt+s"] } }, commands: {} },
    });
    await t.settle();
    expect(t.view.frame()).toContain("▐alt+s▌ settings");
    expect(t.view.frame()).not.toContain("{settings.open}");
  });

  it("Minimal leaves out the sidebar hint, which only the Full interface answers", async () => {
    const t = await open({ emptyState: { suggestions: FOUR }, ui: { mode: "minimal" } });
    const frame = t.view.frame();
    // The one hint row belongs to the composer placeholder, not the welcome.
    expect(frame).not.toContain("ctrl+s settings");
    expect(frame).not.toContain("sidebar");
  });

  it("the words, suggestions and hints are settings", async () => {
    const t = await open({
      emptyState: {
        title: "Hi there",
        suggestions: "Alpha idea | Beta idea",
        hints: "F1 help",
        chooseModel: "Pick one",
        width: 40,
      },
    });
    const frame = t.view.frame();
    expect(frame).toContain("Hi there");
    expect(frame).toContain("Alpha idea");
    expect(frame).toContain("Beta idea");
    expect(frame).not.toContain("Explain this codebase");
    expect(frame).toContain("F1");
    expect(frame).toContain("Pick one");
  });
});
