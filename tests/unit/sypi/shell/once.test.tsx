import { afterEach, describe, expect, it } from "vitest";
import { composerFeature } from "../../../../apps/sypi/src/features/composer/index.ts";
import { createStatusline } from "../../../../apps/sypi/src/features/statusline/index.tsx";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { eventually } from "../../../helpers/eventually.ts";
import { columnOf, mountShell } from "./testing.tsx";

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

async function mount(right: string | undefined, columns: number, model = "claude-4") {
  const t = await mountShell(
    [createStatusline(), composerFeature, sidebarsFeature],
    right === undefined ? {} : { statusline: { left: "", center: "", right } },
    { columns, rows: 36 },
  );
  mounted = t;
  // The session-commands feature owns this segment; a stand-in is enough here.
  t.slots.declare("statusline.segment.context", () => "ctx 18%");
  t.app.set((state) => ({
    ...state,
    runtime: { profile: "Default", workspace: "/work", model },
    context: { percent: 18, certainty: "known" },
  }));
  t.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "Refactor shell" });
  t.client.flush();
  t.client.switchSession("s1");
  return t;
}

const count = (frame: string, needle: string): number => frame.split(needle).length - 1;

describe("the frame says each fact once", () => {
  it("leaves model, context and title to the status line and the docked sidebar", async () => {
    const t = await mount("context,model", 140);
    await eventually(async () => {
      await t.settle();
      expect(count(t.view.frame(), "claude-4")).toBe(1);
      expect(count(t.view.frame(), "18%")).toBe(1);
      expect(count(t.view.frame(), "Refactor shell")).toBe(1);
    });
  });

  it("brings model and title back where the status line and sidebar do not draw them", async () => {
    const t = await mount("", 90);
    await t.settle();
    await eventually(async () => {
      await t.settle();
      const frame = t.view.frame();
      expect(frame).toContain("claude-4");
      expect(frame).toContain("Refactor s");
    });
  });

  it("keeps the context use beside the model in the default bar, with its meter where there is room", async () => {
    const usual = await mount(undefined, 80);
    await eventually(async () => {
      await usual.settle();
      // How wide the time of day is decides whether the meter fits here; the count always does.
      expect(usual.view.frame()).toMatch(/ctx 18%(?: [^\s\u00b7]+)?\s+\u00b7\s+claude-4/u);
    });
    expect(count(usual.view.frame(), "18%")).toBe(1);
    await usual.stop();
    const wide = await mount(undefined, 160);
    await eventually(async () => {
      await wide.settle();
      expect(wide.view.frame()).toMatch(/ctx 18% [^\s\u00b7]+\s+\u00b7\s+claude-4/u);
    });
  });

  it("drops the meter, then the context use, before the model", async () => {
    const long = "a-model-name-of-28-characters";
    const beside = await mount("context,model", 52, long);
    await eventually(async () => {
      await beside.settle();
      expect(beside.view.frame()).toMatch(/ctx 18%\s+\u00b7\s+a-model-name-of-28-characters/u);
    });
    await beside.stop();
    const alone = await mount("context,model", 40, long);
    await eventually(async () => {
      await alone.settle();
      expect(alone.view.frame()).toContain(long);
    });
    expect(alone.view.frame()).not.toContain("18%");
  });

  it("starts the docked sidebar's rows at its captions' left edge", async () => {
    const t = await mount("", 140);
    await t.settle();
    const frame = t.view.frame();
    expect(columnOf(frame, "Refactor shell")).toBe(columnOf(frame, "Sessions"));
  });

  it("renames on a press of the current session in the docked sidebar", async () => {
    const t = await mount("", 140);
    const ran: string[] = [];
    t.actions.provide({ id: "session.rename", run: () => void ran.push("rename") });
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: /Refactor shell/u }));
    expect(ran).toEqual(["rename"]);
  });
});
