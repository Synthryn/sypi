import { expect, it } from "vitest";
import { allows, unknownAllowed } from "../../../../apps/sypi/src/headless/args.ts";

it("warns about the former spelling of a plugin's tool and names the one that works", () => {
  const former = "task-runner: tasks.run";
  expect(allows([former], "task-runner.tasks.run")).toBe(false);
  expect(unknownAllowed([former])).toEqual([
    expect.stringContaining('is written "task-runner.tasks.run"'),
  ]);
  expect(unknownAllowed(["task-runner.tasks.run", "task-runner.command", "command"])).toEqual([]);
});
