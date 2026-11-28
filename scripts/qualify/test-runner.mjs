// test-runner end to end with the real node:test runner: the model runs a project's tests (a tree card
// with the failures' messages and diffs), `/tests` shows the panel, buttons rerun one test, a file and
// the failures, and a failed run the user started reaches the model's next request once.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  click,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const CALC = `const test = require("node:test");
const assert = require("node:assert");
test.describe("calc", () => {
  test.it("adds", () => { assert.strictEqual(1 + 1, 2); });
  test.it("subtracts wrongly", () => { assert.deepStrictEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] }); });
  test.it("skipped one", { skip: "not yet" }, () => {});
  test.describe("inner", () => {
    test.it("throws", () => { throw new Error("boom"); });
  });
});
`;
const GREEN = `const test = require("node:test");
test("fine", () => {});
test("also fine", () => {});
`;
// The first failure is fixed, the second is not.
const HALF = CALC.replace("{ a: 1, b: [1, 3] }", "{ a: 1, b: [1, 2] }");

export const scripts = {
  "run the tests": { tool: "tests.run", args: {} },
  "just the failures": { tool: "tests.run", args: { onlyFailed: true } },
};

/** The newest /tests panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "tests",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function testRunner({ run, out, model, log, fakeModel }) {
  const file = (name) => join(run.workspace, name);
  writeFileSync(file("package.json"), '{"scripts":{"test":"node --test"}}\n');
  writeFileSync(file("calc.test.js"), CALC);
  writeFileSync(file("green.test.js"), GREEN);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "test-runner");
  await sleep(1500);
  const stop = autoApprove(client);
  const shot = (name, options) =>
    log(
      capture(run, join(out, name), {
        settle: 4,
        cols: 140,
        rows: 50,
        cellsOnly: true,
        ...options,
      }),
    );
  const press = async (pattern, what) =>
    viewAction(client, await until(what, () => findAction(client, "tests", pattern)), {
      kind: "press",
    });

  await sendMessage(client, "run the tests please");
  const card =
    (await transcript(client)).filter((row) => row.kind === "tool").at(-1)?.content ?? "";
  check(
    "tests.run returned the tree with both failures described",
    /3 passed, 2 failed, 1 skipped/u.test(card) &&
      card.includes("subtracts wrongly") &&
      card.includes("calc.test.js:5") &&
      card.includes("expected → actual"),
  );
  shot("tests-1-card.png");
  // The card starts folded; a click on its header opens the tree and the failures.
  shot("tests-2-card-open.png", { keys: [click(18, 10)] });

  await pluginCommand(client, "tests", "");
  const listed = await panel(client);
  check(
    "/tests lists the last run, its failures and the rerun buttons",
    listed.includes("Failed tests (2)") &&
      listed.includes("Run the 2 failed again") &&
      listed.includes("Run calc.test.js"),
  );
  shot("tests-3-panel.png", { rows: 60 });

  await press(/^run:test:1$/u, "Run this test");
  await until("the single test to be rerun", async () =>
    (await panel(client)).includes("the failed test"),
  );
  check("one test was rerun", (await panel(client)).includes('(the failed test \\"throws\\")'));
  await press(/^run:all$/u, "Run all tests");
  await until("the full run", async () => (await panel(client)).includes("(all tests)"));

  // The user fixes one failure; the model is told about the failed run the user started.
  writeFileSync(file("calc.test.js"), HALF);
  await press(/^run:failed$/u, "Run the failed again");
  await until("the failed tests to be rerun", async () =>
    (await panel(client)).includes("2 failed tests"),
  );
  const after = await panel(client);
  check(
    "only the failure that is left is red",
    after.includes("1 passed, 1 failed") && after.includes("Failed tests (1)"),
  );
  shot("tests-4-after-fix.png", { rows: 60 });

  await sendMessage(client, "just the failures please");
  const notes = fakeModel
    .output()
    .split("\n")
    .filter((line) => line.startsWith("SYS "));
  check(
    "the next request carried the user's failed run",
    notes.some(
      (line) => line.includes("The user ran the project's tests") && line.includes("boom"),
    ),
  );
  const again =
    (await transcript(client)).filter((row) => row.kind === "tool").at(-1)?.content ?? "";
  check(
    "onlyFailed ran just the remaining failure",
    /the failed test|1 failed/u.test(again) && !again.includes("subtracts wrongly"),
  );
  stop();
}
