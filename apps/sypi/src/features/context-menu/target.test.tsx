import { afterEach, describe, expect, it } from "vitest";
import { contextMenus } from "./controller.ts";
import { configWith } from "../testing.tsx";
import { mountMenu, unmountMenu } from "./harness.tsx";
import { useContextTarget } from "./target.ts";

afterEach(async () => {
  await unmountMenu();
  contextMenus.open.set(undefined);
});

const fakeElement = {
  kind: "div",
  id: "x",
  getRect: () => ({ column: 0, row: 0, width: 10, height: 3 }),
};

type Press = (event: { button: string; column: number; row: number; target: unknown }) => void;

/** Mounts one target and returns its props as the element would get them. */
async function mountTarget(settings: Record<string, Record<string, unknown>> = {}) {
  const props: { current: Record<string, unknown> } = { current: {} };
  const m = await mountMenu({ settings });
  m.say("user-1", "user", "hello");
  function Probe() {
    props.current = useContextTarget("message", { ids: ["user-1"] });
    return <span>probe</span>;
  }
  m.slots.register({
    slot: "palette",
    owner: "test",
    op: { kind: "add" },
    render: () => <Probe />,
  });
  await m.settle();
  return { m, props };
}

const press = (props: { current: Record<string, unknown> }, button: string): void =>
  (props.current["onPointerDown"] as Press)({ button, column: 7, row: 5, target: fakeElement });

describe("a menu target", () => {
  it("opens the menu at the pointer on the secondary button and ignores the primary one", async () => {
    const { props } = await mountTarget();
    press(props, "primary");
    expect(contextMenus.open.get()).toBeUndefined();
    press(props, "secondary");
    const open = contextMenus.open.get();
    expect(open?.targets.map((target) => target.kind)).toEqual(["message"]);
    expect([open?.column, open?.row]).toEqual([7, 5]);
  });

  it("opens nothing on the secondary button once right-click is turned off, and has no handlers while menus are off", async () => {
    const { m, props } = await mountTarget({ contextMenu: { rightClick: false } });
    press(props, "secondary");
    expect(contextMenus.open.get()).toBeUndefined();
    m.config.set(configWith({ contextMenu: { enabled: false } }));
    await m.settle();
    expect(props.current).toEqual({});
  });
});
