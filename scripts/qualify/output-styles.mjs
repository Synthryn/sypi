// Output styles end to end on the real runtime: the /style picker over the built-ins and a style file in
// the package's styles folder, the status segment, and the chosen style's instruction reaching the model
// (concise, the learning style's TODO(human) exercise, then the user's own haiku file).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

export const scripts = { question: { steps: [], final: "A short answer." } };

const view = async ({ plugins }, viewId) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const shown = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === viewId,
  );
  return JSON.stringify(shown.at(-1)?.delivery.view.root ?? "");
};

export async function outputStyles({ run, out, model, log, fakeModel }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  const folder = join(run.state, "data", "output-styles", "styles");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "haiku.md"),
    "---\nname: haiku\ndescription: Answers in three lines of 5-7-5\n---\nAnswer every question as a haiku.\n",
  );
  await installPlugin(client, "output-styles");
  await sleep(1500);
  const shot = (name) =>
    log(capture(run, join(out, name), { settle: 4, rows: 46, cellsOnly: true, timeout: 30 }));
  const marks = () =>
    fakeModel
      .output()
      .split("\n")
      .filter((line) => line.startsWith("SYS "));

  await sendMessage(client, "first question");
  check("with no style picked nothing is added to the request", marks().length === 0);

  await pluginCommand(client, "style", "");
  const picker = await until("the picker", async () => {
    const shown = await view(client, "output-styles");
    return shown.includes("haiku") ? shown : undefined;
  });
  check(
    "the picker lists the built-ins and the user's file with its description",
    ["concise", "learning", "reviewer", "plain"].every((name) => picker.includes(name)) &&
      picker.includes("Answers in three lines of 5-7-5"),
  );
  shot("output-styles-1-picker.png");

  await viewAction(
    client,
    await until("the learning button", () =>
      findAction(client, "output-styles", /^use:learning$/u),
    ),
    { kind: "press" },
  );
  await until("the style to be noted", async () =>
    (await view(client, "output-styles")).includes("Using the learning style"),
  );
  await until("the status segment", async () =>
    (await view(client, "output-styles-status")).includes("learning"),
  );
  await sendMessage(client, "second question");
  check(
    "the learning style's exercise instruction reached the model",
    marks().some((line) => line.includes("TODO(human)")),
  );
  shot("output-styles-2-learning.png");

  await pluginCommand(client, "style", "haiku");
  await sendMessage(client, "third question");
  check(
    "the user's own style file reached the model",
    marks().some((line) => line.includes("Answer every question as a haiku.")),
  );
  shot("output-styles-3-haiku.png");
}
