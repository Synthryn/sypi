import { afterEach, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import { helpFeature } from "../../../../../apps/sypi/src/features/cheatsheet/help.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

it("opens help with the start steps and the other names of a command", async () => {
  const m = await mountFeature(helpFeature, ["palette"], {
    settings: { progress: { reduceMotion: true } },
    columns: 120,
    rows: 40,
    before: ({ actions }) => {
      actions.register({
        id: "projects.open",
        title: "Projects",
        slash: ["projects", "p", "open"],
        run: () => undefined,
      });
    },
  });
  unmount = async () => {
    await m.view.unmount();
    m.uninstall();
  };
  await m.actions.run("help.open");
  await m.settle();
  const frame = m.view.frame();
  expect(frame).toContain("Type a message");
  expect(frame).toContain("/projects");
  expect(frame).toContain("/p /open");
});
