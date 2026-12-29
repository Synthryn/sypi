import { TextArea } from "@synthryn/sytui";
import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteKey } from "../../../../../apps/sypi/src/actions/chord-hint.tsx";
import { askFeature } from "../../../../../apps/sypi/src/features/ask/index.tsx";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../testing.tsx";
import { mount, PACKAGE_MANAGER } from "./harness.tsx";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

describe("a question card that has just appeared", () => {
  it("is not picked, sent or skipped by key or button until the guard has passed", async () => {
    const t = await mount({ ask: { permissionGuardMillis: 1000 } });
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      await t.keys("2{Enter}{Escape}");
      for (const name of ["Submit", "Skip"])
        await t.view.user.press(t.view.getByRole("button", { name }));
      await t.view.user.press(t.view.getByText("yarn", { exact: false }));
      await t.settle();
      expect(t.control.answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await t.keys("{Enter}");
      // What was recommended still stands: nothing typed during the guard chose another.
      expect(t.control.answers).toEqual([["q1", { selected: ["pnpm"], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("is not answered by an Enter held past the guard, only by one after a pause", async () => {
    const t = await mount({ ask: { permissionGuardMillis: 1000 } });
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      const enter = async () => {
        noteKey({ key: "Enter", modifiers: [], eventType: "press" });
        await t.keys("{Enter}");
      };
      for (let held = 0; held < 50; held++) {
        await enter();
        await vi.advanceTimersByTimeAsync(30);
      }
      expect(t.control.answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await enter();
      expect(t.control.answers).toEqual([["q1", { selected: ["pnpm"], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("does not take Alt and a digit during the guard in Minimal", async () => {
    const t = await mount({ ask: { permissionGuardMillis: 1000 }, ui: { mode: "minimal" } });
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      // Tab walks to the answer field and on to the card's keys before the card asks for them.
      await t.keys("{Tab}{Tab}{Alt>}2{/Alt}");
      expect(t.control.answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await t.keys("{Alt>}2{/Alt}");
      expect(t.control.answers).toEqual([["q1", { selected: ["npm"], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("leaves the message box its keys, so words being typed stay in the draft", async () => {
    const answers: unknown[] = [];
    let draft = "";
    function Box(): ReactElement {
      const [text, setText] = useState("");
      return (
        <TextArea
          data-testid="box"
          autoFocus
          className={() => "h-[3rem] w-full"}
          value={text}
          onChange={(value) => {
            draft = value;
            setText(value);
          }}
        />
      );
    }
    const control = {
      answerAsk: async (_id: string, answer: unknown) => {
        answers.push(answer);
        return { ok: true };
      },
    } as unknown as RuntimeControl;
    const m = await mountFeature(askFeature({ control }), ["ask", "composer"], {
      settings: { ask: { permissionGuardMillis: 1000 } },
      before: ({ slots }) => slots.declare("composer", () => <Box />),
    });
    try {
      m.emit({ type: "session.opened", sessionId: "s1", seq: 1, title: "Work" });
      m.client.switchSession("s1");
      await m.settle();
      await m.view.user.keyboard("set replicas to ");
      m.emit({
        type: "ask.requested",
        sessionId: "s1",
        seq: 2,
        askId: "q1",
        callId: "call-q1",
        deadline: null,
        ...PACKAGE_MANAGER,
      });
      await m.settle();
      await m.view.user.keyboard("2");
      await m.settle();
      expect(draft).toBe("set replicas to 2");
      expect(answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      await m.settle();
      // The card has the keys and the room now.
      expect(m.view.queryByRole("textbox", { name: "box" })).toBeNull();
      await m.view.user.keyboard("{Enter}");
      expect(answers).toEqual([{ selected: ["pnpm"], text: "" }]);
    } finally {
      await m.view.unmount();
    }
  });
});
