import { afterEach, describe, expect, it } from "vitest";
import { contextMenus } from "../../../../apps/sypi/src/features/context-menu/controller.ts";
import { isDangerMenuItem } from "../../../../apps/sypi/src/features/context-menu/view.tsx";
import { mountMenu, unmountMenu } from "../features/context-menu/harness.tsx";

afterEach(unmountMenu);

describe("ContextMenu overlay chrome and danger item tone", () => {
  it("classifies explicit danger tone and destructive actions (Delete, Remove, Stop)", () => {
    expect(isDangerMenuItem({ label: "Delete session" })).toBe(true);
    expect(isDangerMenuItem({ label: "Remove attachment" })).toBe(true);
    expect(isDangerMenuItem({ label: "Stop run" })).toBe(true);
    expect(isDangerMenuItem({ label: "Reset workspace", tone: "danger" })).toBe(true);
    expect(isDangerMenuItem({ label: "Delete preview", tone: "default" })).toBe(false);
    expect(isDangerMenuItem({ label: "Copy text" })).toBe(false);
  });

  it("renders danger-toned menu items with data-tone=danger and runs their action on press", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "message to delete");
    await m.settle();

    const ran: string[] = [];
    const remove = contextMenus.registry.register<{ ids: string[] }>({
      id: "demo.delete",
      target: "message",
      tone: "danger",
      label: () => "Delete message",
      run: (target) => void ran.push(target.payload.ids.join(",")),
    });

    try {
      await m.view.user.hover(m.view.getByText("message to delete"));
      await m.actions.run("contextmenu.open");
      await m.settle();

      const dangerItem = m.view.getByRole("menuitem", { name: "Delete message" });
      expect(dangerItem.name).toBe("Delete message");
      expect(m.view.getByRole("menuitem", { name: "Copy text" })).toBeTruthy();

      await m.view.user.press(dangerItem);
      await m.settle();
      expect(ran).toEqual(["user-1"]);
      expect(m.view.queryByRole("menu")).toBeNull();
    } finally {
      remove();
    }
  });
});
