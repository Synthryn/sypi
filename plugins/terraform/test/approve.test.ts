import { afterEach, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const create = JSON.stringify({
  format_version: "1.2",
  resource_changes: [
    {
      address: "aws_s3_bucket.logs",
      mode: "managed",
      type: "aws_s3_bucket",
      change: { actions: ["create"], before: null, after: { bucket: "logs" } },
    },
  ],
});

it("the panel applies the saved plan only after Confirm names the counts, and destroys need a second Confirm", async () => {
  const box = project();
  const on = app(box);
  await on.command();
  await on.press("run:plan");
  await on.press("apply");
  const asked = on.texts().join("\n");
  expect(asked).toContain("1 to add, 1 to change, 1 to destroy, 1 to replace");
  expect(asked).toContain("in infra (default)");
  expect(box.applies()).toEqual([]);
  await on.press("confirm");
  // The first Confirm shows what is destroyed; nothing has run.
  expect(on.texts().join("\n")).toContain("aws_db_instance.old");
  expect(on.badges()).toContain("－ 2 destroyed|danger");
  expect(box.applies()).toEqual([]);
  await on.press("confirm");
  expect(box.applies()).toHaveLength(1);
  expect(on.texts().join("\n")).toContain("Apply complete!");
  expect(on.buttons()).not.toContain("apply");
  expect(on.tableRows()).toEqual([]);
});

it("a plan without destroys applies on the first Confirm, and Cancel applies nothing", async () => {
  const box = project({ "show.json": create });
  const on = app(box);
  await on.press("run:plan");
  await on.press("apply");
  await on.press("cancel");
  expect(on.buttons()).not.toContain("confirm");
  expect(box.applies()).toEqual([]);
  await on.press("apply");
  await on.press("confirm");
  expect(box.applies()).toHaveLength(1);
});

it("Confirm with nothing pending does nothing, and any other press drops a pending apply", async () => {
  const box = project();
  const on = app(box);
  await on.press("confirm");
  await on.press("run:plan");
  await on.press("apply");
  await on.press("refresh");
  await on.press("confirm");
  expect(box.applies()).toEqual([]);
});

it("a protected place needs the second Confirm even without destroys; protectedApply never still refuses", async () => {
  const box = project({ "show.json": create, "infra/.terraform/environment": "production\n" });
  const on = app(box);
  await on.press("run:plan");
  await on.press("apply");
  await on.press("confirm");
  expect(on.badges()).toContain("protected|danger");
  expect(box.applies()).toEqual([]);
  await on.press("confirm");
  expect(box.applies()).toHaveLength(1);

  const never = app(box, { protectedApply: "never" });
  await never.press("run:plan");
  await never.press("apply");
  await never.press("confirm");
  await never.press("confirm");
  expect(never.texts().join("\n")).toContain('protectedApply is "never"');
  expect(box.applies()).toHaveLength(1);
});

it("the plan on screen is dropped once the workspace is no longer the one it was made for", async () => {
  const box = project({ "infra/workspaces.txt": "qa\n" });
  const on = app(box);
  await on.press("run:plan");
  expect(on.tableRows()).toHaveLength(4);
  box.write("infra/.terraform/environment", "qa\n");
  await on.press("refresh");
  expect(on.tableRows()).toEqual([]);
  expect(on.texts().join("\n")).toContain("made for workspace default");
  expect(on.buttons()).not.toContain("apply");
});
