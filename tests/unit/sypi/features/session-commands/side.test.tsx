import { describe, expect, it } from "vitest";
import { shippedActionRegistry } from "../../../../helpers/shipped-actions.ts";
import type { RuntimeControl, SideOutcome } from "../../../../../apps/sypi/src/runtime/control.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { mount } from "./harness.tsx";
import { sessionCommandsFeature } from "../../../../../apps/sypi/src/features/session-commands/index.ts";

describe("/side", () => {
  it("asks on the side thread, shows the answer in a panel and adds nothing to the conversation", async () => {
    const t = await mount();
    try {
      await t.message("main question");
      const before = t.messages();
      await t.run("session.side", "what is 6 times 7?");
      expect(t.control.asked).toEqual(["what is 6 times 7?"]);
      expect(t.view.frame()).toContain("Side question");
      expect(t.view.frame()).toContain("what is 6 times 7?");
      expect(t.view.frame()).toContain("42");
      expect(t.messages()).toEqual(before);
      expect(t.control.compactions).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it("shows the question as pending until the answer arrives, and Stop cancels exactly that question", async () => {
    const t = await mount();
    try {
      t.control.sideAnswer = new Promise<SideOutcome>(() => undefined);
      await t.run("session.side", "slow one");
      expect(t.view.frame()).toContain("Asking");
      await t.view.user.press(t.view.getByRole("button", { name: "Stop" }));
      await t.settle();
      expect(t.control.cancelledSides).toHaveLength(1);
      expect(t.control.cancelledSides[0]).toMatch(/^side-1-/u);
    } finally {
      await t.close();
    }
  });

  it("dismissing a pending question cancels it, and its late answer never reappears", async () => {
    const t = await mount();
    try {
      let answer!: (outcome: SideOutcome) => void;
      t.control.sideAnswer = new Promise<SideOutcome>((resolve) => {
        answer = resolve;
      });
      await t.run("session.side", "dismiss me");
      await t.view.user.press(t.view.getByRole("button", { name: "Dismiss" }));
      await t.settle();
      expect(t.control.cancelledSides).toHaveLength(1);
      answer({ status: "answered", text: "too late" });
      await t.settle();
      expect(t.view.frame()).not.toContain("too late");
      expect(t.view.frame()).not.toContain("Side question");
    } finally {
      await t.close();
    }
  });

  it("shows the reason when the runtime cannot answer", async () => {
    const t = await mount();
    try {
      t.control.sideAnswer = Promise.resolve({ status: "failed", reason: "no model is selected" });
      await t.run("session.side", "anything");
      expect(t.view.frame()).toContain("No answer: no model is selected");
    } finally {
      await t.close();
    }
  });

  it("shows what the question cost, in the user's own receipt wording", async () => {
    const t = await mount();
    try {
      t.control.sideAnswer = Promise.resolve({
        status: "answered",
        text: "42",
        usage: { inputTokens: 1234, outputTokens: 56, totalTokens: 1290, costUsd: 0.0021 },
      });
      await t.run("session.side", "q");
      expect(t.view.frame()).toContain("1,234 in · 56 out · $0.0021");
    } finally {
      await t.close();
    }
    const custom = await mount({
      session: { sideReceipt: "spent {total} tokens", sideReceiptUnknown: "n/a" },
    });
    try {
      custom.control.sideAnswer = Promise.resolve({
        status: "answered",
        text: "42",
        usage: { inputTokens: null, outputTokens: null, totalTokens: 90, costUsd: null },
      });
      await custom.run("session.side", "q");
      expect(custom.view.frame()).toContain("spent 90 tokens");
    } finally {
      await custom.close();
    }
  });

  it("draws no receipt when the provider reported none or the template is empty", async () => {
    const t = await mount({ session: { sideReceipt: "" } });
    try {
      t.control.sideAnswer = Promise.resolve({
        status: "answered",
        text: "42",
        usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, costUsd: null },
      });
      await t.run("session.side", "q");
      expect(t.view.frame()).toContain("42");
      expect(t.view.frame()).not.toContain("1 in");
    } finally {
      await t.close();
    }
  });

  it("needs a question, and a bare /side closes an open panel", async () => {
    const t = await mount();
    try {
      expect(await t.run("session.side")).toMatchObject({ ok: false });
      await t.run("session.side", "q");
      await t.run("session.side");
      expect(t.view.frame()).not.toContain("Side question");
    } finally {
      await t.close();
    }
  });

  it("uses the user's panel wording", async () => {
    const t = await mount({ session: { sideTitle: "Aside", sideNote: "off the record" } });
    try {
      await t.run("session.side", "q");
      expect(t.view.frame()).toContain("Aside");
      expect(t.view.frame()).toContain("off the record");
    } finally {
      await t.close();
    }
  });
});

describe("a runtime without these abilities", () => {
  it("says so instead of pretending", async () => {
    const t = await mount();
    try {
      const bare: RuntimeControl = {
        send: t.control.send,
        stop: t.control.stop,
        approve: t.control.approve,
        shell: t.control.shell,
      };
      const other = shippedActionRegistry();
      sessionCommandsFeature({ client: t.client, control: bare }).install({
        slots: createSlotRegistry(),
        client: t.client,
        app: t.app,
        config: t.config,
        actions: other,
      });
      for (const id of ["workspace.cd", "session.compact", "session.side"]) {
        const result = await other.run(id, "x");
        expect(result).toMatchObject({ ok: false });
      }
    } finally {
      await t.close();
    }
  });
});
