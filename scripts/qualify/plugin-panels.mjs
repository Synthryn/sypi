// Plugin surfaces on the real runtime: the /ssh hosts panel (a host added, not yet approved) and the
// Memory page with three saved memories and a reflection the model proposed, waiting for approval.
import { join } from "node:path";
import {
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

const write = (id, text) => ({
  tool: "memory.write",
  args: { id, text, source: "qualify" },
});
export const scripts = {
  "remember the coffee": {
    steps: [
      write("coffee-1", "The user drinks flat whites without sugar."),
      write("coffee-2", "The user buys beans from the corner roaster on Fridays."),
      write("coffee-3", "The user's grinder is set to 14 clicks for espresso."),
    ],
    final: "Saved three notes.",
  },
  "reflect on the coffee": {
    steps: [{ tool: "memory.reflect", args: { topic: "coffee" } }],
    final: "I proposed one summary.",
  },
  // The reflection child's request: its answer becomes the proposal.
  "flat whites": {
    steps: [],
    final:
      "The user takes espresso drinks seriously: flat whites, a Friday roaster and a 14-click grinder.",
  },
};

export async function pluginPanels({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "ssh-hosts");
  await installPlugin(client, "memory");

  await pluginCommand(client, "ssh");
  const add = await until("the add field", () => findAction(client, "ssh", /^add$/u));
  await viewAction(client, add, { kind: "input", text: "lh jarod@localhost" });
  await sleep(1500);
  await pluginCommand(client, "ssh", "lh");
  await sleep(1500);
  log(
    capture(run, join(out, "ssh-panel-150.png"), {
      settle: 3,
      cols: 150,
      rows: 44,
      cellsOnly: true,
    }),
  );
  log(
    capture(run, join(out, "ssh-panel-80.png"), { settle: 3, cols: 80, rows: 36, cellsOnly: true }),
  );

  await sendMessage(client, "remember the coffee notes");
  check(
    "three memories were written",
    (await transcript(client)).filter((entry) => entry.tool === "memory.write").length === 3,
  );
  // The attached client sends this one itself: the reflection row must end completed, with its result.
  log(
    capture(run, join(out, "reflect-attached.png"), {
      settle: 4,
      cellsOnly: true,
      keys: ["reflect on the coffee notes", "\r", "\x1bo", click(10, 9)],
    }),
  );
  const reflect = (await transcript(client)).find((entry) => entry.tool === "memory.reflect");
  check(
    "the delegated reflection call finished with its result",
    reflect?.status === "completed" &&
      reflect.content !== "" &&
      !/outcome unknown/u.test(reflect.content),
  );
  const keys = ["\x10", "Memory", "\r"];
  log(
    capture(run, join(out, "memory-150.png"), {
      settle: 3,
      cols: 150,
      rows: 50,
      cellsOnly: true,
      keys,
    }),
  );
  log(
    capture(run, join(out, "memory-80.png"), {
      settle: 3,
      cols: 80,
      rows: 40,
      cellsOnly: true,
      keys,
    }),
  );
}
