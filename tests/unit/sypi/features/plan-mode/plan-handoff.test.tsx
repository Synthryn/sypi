import { afterEach, describe, expect, it } from "vitest";
import type { ModelEntry } from "../../../../../apps/sypi/src/runtime/models.ts";
import { approve, frame, model, mount, openSession, planPanel, unmount } from "./harness.tsx";

afterEach(unmount);

describe("a fresh session seeded with a recap", () => {
  const talk = ["plan the login rework", "I looked at the checks and propose changing one"];
  const summary = { status: "answered", text: "Goal: rework login" } as const;

  it("carries the recap and the plan, never the transcript", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }), {
      plan: { freshSession: "always" },
      summary,
    });
    openSession(t, talk);
    await approve(t);
    expect(t.summaries).toHaveLength(1);
    expect(t.started).toHaveLength(1);
    const [seed] = t.seeded;
    expect(seed).toContain("Goal: rework login");
    expect(seed).toContain("Rework login\n1. Change the check");
    expect(seed).not.toContain("I looked at the checks");
  });

  it("a failed recap says so and still starts the session with the plan alone", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }), {
      plan: { freshSession: "always" },
    });
    openSession(t, talk);
    await approve(t);
    expect(frame(t)).toContain("Could not summarize");
    expect(t.seeded).toEqual([expect.stringContaining("Rework login")]);
    expect(t.seeded[0]).not.toContain("recap");
  });

  it("plan.freshSummary off asks the summary model nothing", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }), {
      plan: { freshSession: "always", freshSummary: false },
      summary,
    });
    openSession(t, talk);
    await approve(t);
    expect(t.summaries).toEqual([]);
    expect(t.started).toHaveLength(1);
  });
});

describe("running an approved plan on another model", () => {
  const same = [model("strong"), model("cheap")];
  const start = (
    plan: Record<string, unknown>,
    options: { models?: ModelEntry[]; auto?: boolean; texts?: Record<string, unknown> } = {},
  ) => {
    const models = options.models ?? same;
    return mount(options.texts ?? {}, planPanel("planning", { plan: true }), {
      models,
      current: models[0]?.key ?? "",
      plan: { executeModel: "cheap", ...plan },
      prewalk: options.auto ?? false,
    });
  };

  it("is offered as a button; choosing it switches, announces and then sends the approval", async () => {
    const t = await start({});
    openSession(t);
    await approve(t);
    expect(t.view.frame()).toContain("Run on cheap");
    expect(t.selected).toEqual([]);
    expect(t.sent).toEqual([]);
    await t.view.user.pointer({ target: t.view.getByText("Run on cheap"), action: "click" });
    await t.settle();
    expect(t.selected).toEqual(["acme:cheap"]);
    expect(frame(t)).toContain("Running the approved plan on cheap");
    expect(t.sent).toEqual([expect.stringContaining("approved")]);
  });

  it("Stay here keeps the model", async () => {
    const t = await start({});
    openSession(t);
    await approve(t);
    await t.view.user.pointer({ target: t.view.getByText("Stay here"), action: "click" });
    await t.settle();
    expect(t.selected).toEqual([]);
    expect(t.sent).toEqual([expect.stringContaining("approved")]);
  });

  it("with no Execution model nothing is offered and nothing switches", async () => {
    const t = await start({ executeModel: "" });
    openSession(t);
    await approve(t);
    expect(t.selected).toEqual([]);
    expect(t.view.frame()).not.toContain("Run on");
  });

  it("prewalk.auto off never switches by itself; on switches after approval, announced, no question", async () => {
    const off = await start({}, { texts: { executeOffer: "" } });
    openSession(off);
    await approve(off);
    expect(off.selected).toEqual([]);
    expect(off.sent).toEqual([expect.stringContaining("approved")]);
    await unmount();

    const on = await start({}, { auto: true });
    openSession(on);
    await approve(on);
    expect(on.selected).toEqual(["acme:cheap"]);
    expect(on.view.frame()).not.toContain("Run on cheap");
    expect(frame(on)).toContain("Running the approved plan on cheap");
    expect(on.sent).toEqual([expect.stringContaining("approved")]);
  });

  it("another account asks first: declining keeps the model and still sends the plan on", async () => {
    const models = [model("strong"), model("cheap", "other")];
    const t = await start({}, { models, auto: true });
    openSession(t);
    await approve(t);
    expect(t.view.frame()).toContain("different account");
    expect(t.selected).toEqual([]);
    await t.view.user.pointer({ target: t.view.getByText("Stay on current"), action: "click" });
    await t.settle();
    expect(t.selected).toEqual([]);
    expect(t.sent).toEqual([expect.stringContaining("approved")]);
  });

  it("another account switches once the person agrees", async () => {
    const models = [model("strong"), model("cheap", "other")];
    const t = await start({}, { models, auto: true });
    openSession(t);
    await approve(t);
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.selected).toEqual(["other:cheap"]);
  });

  it("an unknown model is reported and the plan carries on with the current one", async () => {
    const t = await start({ executeModel: "missing" }, { auto: true });
    openSession(t);
    await approve(t);
    expect(t.selected).toEqual([]);
    expect(frame(t)).toContain("Could not switch to missing");
    expect(t.sent).toEqual([expect.stringContaining("approved")]);
  });

  it("in a fresh session the model switch follows the new session", async () => {
    const t = await start({ freshSession: "always" }, { auto: true });
    openSession(t);
    await approve(t);
    expect(t.started).toHaveLength(1);
    expect(t.selected).toEqual(["acme:cheap"]);
  });
});
