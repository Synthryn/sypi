import { afterEach, expect, it } from "vitest";
import { setCommandSafety } from "../../../packages/runtime/src/sessions/command-policy.ts";
import { app, cleanup, project } from "./helpers.ts";

afterEach(() => {
  setCommandSafety({ deny: [] });
  cleanup();
});

it("a denied command rule stops a task from starting", async () => {
  setCommandSafety({ deny: ["make"] });
  const run = app(project());
  const result = await run.call("tasks.run", { name: "make:ok" });
  expect(result["job"]).toBe("");
  expect(JSON.stringify(result)).toContain("standing deny pattern");
});
