import { afterEach, describe, expect, it } from "vitest";
import { contextMenus } from "../../../../../apps/sypi/src/features/context-menu/controller.ts";
import { configWith } from "../testing.tsx";
import { mountMenu, unmountMenu } from "./harness.tsx";
import {
  useContextTarget,
  type ContextTargetProps,
} from "../../../../../apps/sypi/src/features/context-menu/target.ts";

afterEach(async () => {
  await unmountMenu();
  contextMenus.open.set(undefined);
});

async function mountTarget(settings: Record<string, Record<string, unknown>> = {}) {
  const props: { current: ContextTargetProps } = { current: {} };
  const m = await mountMenu({ settings });
  m.say("user-1", "user", "hello");
  function Probe() {
    props.current = useContextTarget("message", { ids: ["user-1"] });
    return <div {...props.current}>probe</div>;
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

const press = (
  m: Awaited<ReturnType<typeof mountMenu>>,
  button: "primary" | "secondary",
): Promise<void> =>
  m.view.user.pointer({
    target: m.view.getByText("probe", { exact: false }),
    action: "down",
    button,
  });

describe("a menu target", () => {
  it("opens the menu at the pointer on the secondary button and ignores the primary one", async () => {
    const { m } = await mountTarget();
    await press(m, "primary");
    await m.view.user.pointer({
      target: m.view.getByText("probe", { exact: false }),
      action: "up",
      button: "primary",
    });
    expect(contextMenus.open.get()).toBeUndefined();
    await press(m, "secondary");
    const open = contextMenus.open.get();
    expect(open?.targets.map((target) => target.kind)).toEqual(["message"]);
    expect(open?.column).toBeGreaterThanOrEqual(0);
  });

  it("opens nothing on the secondary button once right-click is turned off, and has no handlers while menus are off", async () => {
    const { m, props } = await mountTarget({ contextMenu: { rightClick: false } });
    await press(m, "secondary");
    expect(contextMenus.open.get()).toBeUndefined();
    m.config.set(configWith({ contextMenu: { enabled: false } }));
    await m.settle();
    expect(Object.keys(props.current)).toEqual(["id"]);
  });
});
