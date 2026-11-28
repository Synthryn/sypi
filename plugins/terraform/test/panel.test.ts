import { afterEach, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

it("/tf shows where it runs, and a plan as chips, a table and the attributes of the chosen resource", async () => {
  const box = app(project());
  await box.command();
  expect(box.badges()).toEqual(["terraform|info", "default|neutral", "infra|neutral"]);
  await box.press("run:plan");
  expect(box.badges()).toEqual([
    "terraform|info",
    "default|neutral",
    "infra|neutral",
    "1 to add|success",
    "1 to change|warning",
    "1 to destroy|danger",
    "1 to replace|danger",
  ]);
  expect(box.tableRows().map((row) => row.slice(0, 2))).toEqual([
    ["to change", "aws_instance.web"],
    ["to add", "aws_s3_bucket.logs"],
    ["to destroy", "aws_db_instance.old"],
    ["to replace", "aws_lb.main"],
  ]);
  expect(box.diffs()[0]).toContain('-ami = "ami-1"\n+ami = "ami-2"');
  await box.press("select:3");
  expect(box.diffs()[0]).toBe('-name = "lb-a"\n+name = "lb-b"');
});

it("a plan the model made shows in the panel, with a button that puts the apply request in the message", async () => {
  const box = app(project());
  const digest = await box.planned();
  await box.command();
  expect(box.tableRows()).toHaveLength(4);
  expect(box.buttons()).toContain(
    `client:insert:Apply the saved Terraform plan ${digest} in infra`,
  );
  expect(box.buttons()).not.toContain("run:apply");
  expect(box.texts().join("\n")).toContain(digest);
});

it("chip text, labels and the number of rows come from settings", async () => {
  const box = app(project(), {
    chipFormat: "{action}: {count}",
    actionLabels: { create: "new", update: "edit" },
    panelRows: 2,
  });
  await box.planned();
  await box.command();
  expect(box.badges()).toContain("new: 1|success");
  expect(box.badges()).toContain("edit: 1|warning");
  expect(box.tableRows()).toHaveLength(2);
  expect(box.texts().join("\n")).toContain("2 more");
  box.setConfig({ dir: "infra", panelRows: 3, actionLabels: { create: "add" } });
  await box.press("refresh");
  expect(box.tableRows()).toHaveLength(3);
  expect(box.tableRows()[1]?.[0]).toBe("add");
});

it("a protected workspace or directory is badged in the danger tone", async () => {
  const workspace = app(project({ "infra/.terraform/environment": "prod\n" }));
  await workspace.command();
  expect(workspace.badges()).toEqual(expect.arrayContaining(["prod|danger", "protected|danger"]));
  const directory = app(project(), { dir: "envs/prod" });
  await directory.command();
  expect(directory.badges()).toEqual(
    expect.arrayContaining(["default|danger", "protected|danger"]),
  );
});

it("Validate, Check format and List state show their results; typing a directory switches to it and drops the old plan", async () => {
  const box = app(
    project({ "infra/unformatted.txt": "main.tf\n", "infra/state.txt": "aws_instance.web\n" }),
  );
  await box.command();
  await box.press("run:fmt");
  expect(box.tableRows()).toEqual([["main.tf"]]);
  await box.press("run:state");
  expect(box.tableRows()).toEqual([["aws_instance.web", "aws_instance", "managed"]]);
  await box.press("run:validate");
  expect(box.texts().join("\n")).toBe("The configuration is valid.");
  await box.press("run:plan");
  expect(box.tableRows()).toHaveLength(4);
  await box.type("dir", "envs/prod");
  expect(box.badges()).toContain("envs/prod|neutral");
  expect(box.tableRows()).toEqual([]);
});

it("a directory the panel cannot use becomes a notice, and with no program only Refresh is offered", async () => {
  const box = app(project());
  await box.type("dir", "missing");
  expect(box.texts().join("\n")).toContain("does not exist");
  const none = app(project(), { binary: "/nowhere/terraform" });
  await none.command();
  expect(none.texts().join("\n")).toContain("not an executable");
  expect(none.buttons()).toEqual(["refresh"]);
});

it("the status segment names the workspace, hides outside a Terraform directory, and follows its settings", async () => {
  const box = project({ "infra/.terraform/environment": "staging\n" });
  const on = app(box);
  await on.hook();
  expect(on.statuses.at(-1)).toMatchObject({ text: "tf staging", tone: "" });
  on.setConfig({ statusFormat: "{dir} @ {workspace}" });
  await on.call("tf.validate");
  expect(on.statuses.at(-1)?.text).toBe("infra @ staging");
  on.setConfig({ dir: "nothing-here" });
  await on.hook();
  expect(on.statuses.at(-1)?.text).toBe("");
  const off = app(box, { statusSegment: false });
  await off.hook();
  expect(off.statuses.at(-1)?.text ?? "").toBe("");
});

it("the status segment is toned danger in a protected place unless statusTone is off", async () => {
  const box = project({ "infra/.terraform/environment": "production\n" });
  const on = app(box);
  await on.hook();
  expect(on.statuses.at(-1)).toMatchObject({
    text: "tf production",
    kind: "badges",
    tone: "danger",
  });
  const calm = app(box, { statusTone: false });
  await calm.hook();
  expect(calm.statuses.at(-1)).toMatchObject({ text: "tf production", kind: "text" });
});
