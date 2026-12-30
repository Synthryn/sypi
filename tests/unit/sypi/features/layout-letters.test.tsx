import type * as Sytui from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";
import type { ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { keyPresetsFeature } from "../../../../apps/sypi/src/features/key-presets/index.ts";
import { todoBoardFeature } from "../../../../apps/sypi/src/features/todos/board/index.tsx";
import { BOARD_OPEN } from "../../../../apps/sypi/src/features/todos/board/model.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { RENAMED_SYTUI } from "../../../helpers/sytui-version.ts";
import { mount } from "./composer/harness.tsx";
import { freshRoot, mountOnboarding } from "./onboarding/harness.tsx";
import { openPage } from "./profiles/editor-kit.ts";
import { mountProfiles, testAdmin } from "./profiles/harness.tsx";
import { mountFeature } from "./testing.tsx";

/** The US key under the Cyrillic letters typed below. */
const { US } = vi.hoisted(() => ({
  US: { т: "n", ы: "s", ч: "x", В: "d" } as Readonly<Record<string, string>>,
}));

// The newer SyTUI's `TextArea` names `shortcutKey` on the event it hands `onKeyDown`.
vi.mock("@synthryn/sytui", async (importOriginal) => {
  const actual = await importOriginal<typeof Sytui>();
  const { createElement } = await import("react");
  const TextArea = (props: ComponentProps<typeof actual.TextArea>) =>
    createElement(actual.TextArea, {
      ...props,
      onKeyDown: (event) => {
        props.onKeyDown?.(Object.assign(event, { shortcutKey: US[event.key] }));
      },
    });
  return { ...actual, TextArea };
});

/** The prototype of SyTUI's key events, taken from one that a real key press sent. */
async function keyEventPrototype(): Promise<object> {
  let prototype: object | undefined;
  const view = await render(
    <input onKeyDown={(event) => (prototype = Object.getPrototypeOf(event))} />,
  );
  await view.user.press(view.getByRole("textbox"));
  await view.user.keyboard("a");
  await view.unmount();
  if (prototype === undefined) throw new Error("the key press reached no handler");
  return prototype;
}

// The pinned SyTUI's key events carry no `shortcutKey`; this is what the one that sends the
// base-layout key puts on them. That build sets its own, which this cannot stand in for.
describe.skipIf(RENAMED_SYTUI)("letter keys on a layout with another script", () => {
  beforeAll(async () => {
    // For plain elements. The event class is not exported; its constructor's `this.key = …` goes through this setter.
    Object.defineProperty(await keyEventPrototype(), "key", {
      configurable: true,
      set(this: object, key: string) {
        Object.defineProperties(this, {
          key: { value: key, enumerable: true },
          shortcutKey: { value: US[key], enumerable: true },
        });
      },
    });
  });
  const undo: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of undo.splice(0)) await stop();
  });

  it("start a profile with n, in the editor and on the client's list", async () => {
    const m = await mountProfiles(testAdmin());
    await openPage(m);
    await m.keys("т");
    expect(m.view.frame()).toContain("choose a starter");
    await m.keys("{Escape}");
    await m.keys("v");
    await m.keys("т");
    expect(m.view.frame()).toContain("inherits from");
  });

  it("skip a setup step with s", async () => {
    const m = await mountOnboarding(freshRoot('[onboarding]\nsteps = "welcome,keys,done"\n'));
    await m.keys("{ArrowRight}");
    await m.settle();
    await m.keys("ы");
    await m.settle();
    expect(m.view.queryByRole("button", { name: /Go to step 2: .*\(skipped\)/u })).not.toBeNull();
  });

  it("act on the todo board", async () => {
    const send = vi.fn<(text: string) => Promise<{ ok: true }>>(async () => ({ ok: true }));
    const m = await mountFeature(
      todoBoardFeature({ control: { send } as unknown as RuntimeControl }),
      ["transcript", "composer"],
      { columns: 120, rows: 30 },
    );
    undo.push(() => m.view.unmount());
    m.client.switchSession("s1");
    m.emit({
      type: "todo.updated",
      sessionId: "s1",
      seq: 1,
      phases: [{ name: "Fix", items: [{ content: "Patch the parser", status: "in_progress" }] }],
    });
    await m.actions.run(BOARD_OPEN);
    await m.settle();
    await m.view.user.keyboard("ы");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("edit the draft in vim's normal mode, keeping the letter's case", async () => {
    const m = await mount({ keys: { preset: "vim" } });
    keyPresetsFeature.install(m.context);
    await m.view.user.keyboard("one two three{Escape}");
    await m.view.user.keyboard("ч");
    expect(m.view.frame()).toContain("one two thre");
    expect(m.view.frame()).not.toContain("three");
    // `D` deletes to the end of the line at once; `d` would only wait for a motion.
    await m.view.user.keyboard("В");
    expect(m.view.frame()).not.toContain("2d");
  });
});
