import { showFocus } from "../../../../helpers/sytui-version.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const button = (nodeId: string, label: string): PublicClientNode => ({
  kind: "button",
  nodeId,
  label,
});
const text = (nodeId: string, body: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: body,
});
const field = (nodeId: string, label: string): PublicClientNode => ({
  kind: "input",
  nodeId,
  label,
  value: "",
  maxBytes: 100,
});
const group = (
  nodeId: string,
  label: string,
  ...children: PublicClientNode[]
): PublicClientNode => ({
  kind: "group",
  nodeId,
  label,
  children,
});
const lines = (count: number): PublicClientNode[] =>
  Array.from({ length: count }, (_, i) => text(`l${i}`, `row ${i}`));
const named = (name: RegExp) => ({ name });

async function mount(
  root: PublicClientNode,
  options: {
    columns?: number;
    rows?: number;
    settings?: Record<string, Record<string, unknown>>;
  } = {},
) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ packageId: "jobs", root })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns: options.columns ?? 45,
    rows: options.rows ?? 60,
    ...(options.settings === undefined ? {} : { settings: options.settings }),
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  const publish = async (next: PublicClientNode): Promise<void> => {
    fake.set({
      deliveries: [
        delivery({ packageId: "jobs", revision: `r${fake.actions.length}`, root: next }),
      ],
    });
    await m.settle();
  };
  return { m, fake, publish };
}

const sent = (fake: { actions: { nodeId: string }[] }): string[] =>
  fake.actions.map((action) => action.nodeId);

describe("the panel's height while the keyboard is in it", () => {
  const long = group("root", "Jobs", button("run", "Run"), ...lines(50));
  const rest = { pluginViews: { focusShare: 10, focusSharePhone: 10 } };

  // The first control takes the keyboard when the panel mounts, so these panels start focused.
  it("grows beyond its resting cap on a phone", async () => {
    const { m } = await mount(long);
    expect(m.view.frame()).toContain("row 12");
    await unmount?.();
    const held = await mount(long, { settings: rest });
    expect(held.m.view.frame()).not.toContain("row 12");
  });

  it("stays grown when a press republishes the panel", async () => {
    const { m, publish } = await mount(long);
    await m.view.user.press(m.view.getByRole("button", named(/^Run$/u)));
    await publish(group("root", "Jobs", button("run", "Run"), ...lines(51)));
    expect(m.view.frame()).toContain("row 12");
  });

  it("grows on a desktop window too, by its own setting", async () => {
    const wide = { columns: 120, rows: 44 };
    const { m } = await mount(long, wide);
    expect(m.view.frame()).toContain("row 12");
    await unmount?.();
    const held = await mount(long, { ...wide, settings: rest });
    expect(held.m.view.frame()).not.toContain("row 12");
  });
});

describe("a field that is partly out of view", () => {
  it.each([5, 6, 7, 8, 9])(
    "is scrolled whole into view when it takes the keyboard (%i rows above it)",
    async (above) => {
      // At the resting cap the second field's box starts near the last rows of the frame.
      const { m } = await mount(
        group("root", "Jobs", field("first", "First"), ...lines(above), field("name", "Second")),
        { settings: { pluginViews: { focusSharePhone: 10 } } },
      );
      // The first field, its Apply button, then the second field.
      await showFocus(m.view.user);
      await m.view.user.keyboard("{Tab}{Tab}");
      await m.settle();
      // The focused field wears its ring: the frame's top and bottom edges are both on screen.
      expect(m.view.frame()).toMatch(/Second\s*\n.*[╭┌].*\n.*\n.*[╰└]/u);
    },
  );
});

describe("the keyboard after a press that makes new content", () => {
  it("goes to the first field of a form the press opened", async () => {
    const { m, fake, publish } = await mount(
      group("root", "Pads", button("new", "New pad"), button("other", "Refresh")),
    );
    await m.view.user.press(m.view.getByRole("button", named(/^New pad$/u)));
    await publish(
      group(
        "root",
        "Pads",
        group("editor", "New pad", field("ed-name", "Name"), button("ed-save", "Save")),
        button("other", "Refresh"),
      ),
    );
    await m.view.user.keyboard("x");
    await m.settle();
    expect(m.view.frame()).toContain("x");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(sent(fake)).toEqual(["new", "ed-name"]);
  });

  it("goes to the primary button of a card the press staged, which scrolls into view", async () => {
    const before = group("root", "Try", ...lines(30), button("send", "Send the request"));
    const { m, fake, publish } = await mount(before, {
      settings: { pluginViews: { focusSharePhone: 10 } },
    });
    await m.view.user.press(m.view.getByRole("button", named(/^Send the request$/u)));
    await publish(
      group(
        "root",
        "Try",
        group(
          "approval",
          "Approve: GET /pets",
          text("note", "Nothing is sent yet"),
          button("approve", "Approve and send"),
        ),
        ...lines(30),
        button("send", "Send the request"),
      ),
    );
    await m.settle();
    expect(m.view.frame()).toContain("Approve and send");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(sent(fake)).toEqual(["send", "approve"]);
  });
});

describe("the landing while a panel is open", () => {
  it("is told a live panel is open, and not when the panel is docked", async () => {
    const { m } = await mount(group("root", "Jobs", button("run", "Run")));
    expect(m.app.get().panelOpen).toBe(true);
    await unmount?.();
    const docked = await mount(group("root", "Jobs", button("run", "Run")), {
      settings: { pluginViews: { dockedPanels: "jobs" } },
    });
    expect(docked.m.app.get().panelOpen ?? false).toBe(false);
  });
});
