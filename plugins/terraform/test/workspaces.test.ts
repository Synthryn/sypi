import { afterEach, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

it("lists the workspaces with the current one marked, and selects an existing one without TF_WORKSPACE", async () => {
  const box = project({ "infra/workspaces.txt": "qa\nprod\n" });
  const on = app(box);
  const list = await on.call("tf.workspace.list");
  expect(list.rows).toEqual([
    ["default", "current"],
    ["qa", ""],
    ["prod", ""],
  ]);
  expect(list.summary).toBe("3 workspaces, current default.");
  const picked = await on.call("tf.workspace.select", { name: "qa" });
  expect(picked).toMatchObject({ status: "ok", workspace: "qa" });
  expect((await on.call("tf.workspace.list")).summary).toContain("current qa");
  expect(box.calls().filter((line) => line.includes("|select|"))[0]).toMatch(/^ws=\|/u);
});

it("an unknown workspace and a flag-like name are refused before anything changes", async () => {
  const box = project();
  const on = app(box);
  expect((await on.call("tf.workspace.select", { name: "nope" })).text).toContain(
    "no workspace nope",
  );
  expect((await on.call("tf.workspace.select", { name: "-lock=false" })).refused).toBe(true);
  expect((await on.call("tf.workspace.select", {})).refused).toBe(true);
  expect(box.calls().some((line) => line.includes("|select|"))).toBe(false);
});

it("the panel lists workspaces as buttons and Select switches, showing the new one in the badges", async () => {
  const box = project({ "infra/workspaces.txt": "qa\n" });
  const on = app(box);
  await on.press("run:workspaces");
  expect(on.buttons()).toEqual(expect.arrayContaining(["ws:0", "ws:1"]));
  await on.press("ws:1");
  expect(on.badges()).toContain("qa|neutral");
  expect(on.buttons()).not.toContain("ws:0");
});

it("root modules below the workspace are found: one is the panel's start, several are buttons to pick from", async () => {
  const one = app(project({ "a/main.tf": "terraform {}\n" }), { dir: "." });
  await one.command();
  expect(one.badges()).toContain("a|neutral");
  expect(one.buttons().filter((id) => id.startsWith("root:"))).toEqual([]);
  const two = app(
    project({
      "a/main.tf": "terraform {}\n",
      "b/v.tf": 'provider "aws" {}\n',
      "modules/m/x.tf": "terraform {}\n",
    }),
    { dir: "." },
  );
  await two.command();
  expect(two.buttons().filter((id) => id.startsWith("root:"))).toEqual(["root:0", "root:1"]);
  await two.press("root:1");
  expect(two.badges()).toContain("b|neutral");
});
