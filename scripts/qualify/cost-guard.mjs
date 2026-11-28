// Cost guard end to end on the real runtime: a session token limit with a 50% warning, two answered
// turns (the second reaches the limit and raises an error notice), a third turn the runtime refuses
// before it reaches the model, /budget with spend by model, and the panel's "Raise limit for this
// session" button, after which the next turn is answered again.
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
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

export const scripts = { question: { steps: [], final: "A short answer." } };

const SETTINGS = {
  sessionTokenLimit: 2500,
  warnThresholds: [50],
  raiseTokens: 5000,
  prices: [{ model: "fake-model", input: 1000, output: 2000 }],
};

const notices = async ({ plugins }) =>
  (await plugins.contributionSnapshot("qualify")).snapshot.deliveries
    .filter(({ delivery }) => delivery.kind === "notification")
    .map(({ delivery }) => `${delivery.severity}: ${delivery.text}`);
const panel = async ({ plugins }) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "cost-guard",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
};

export async function costGuard({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  // Package settings go through the profile editor, as the Plugins settings page does.
  await client.peer.openProfileEditor(client.profileId);
  const guard = client.peer.getProfileEditorState(client.profileId)?.guard;
  await client.peer.setPluginSettings(
    client.profileId,
    [{ origin: "local:sypi-cost-guard", packageId: "cost-guard", value: SETTINGS }],
    guard,
  );
  await client.peer.saveProfileEditor(
    client.profileId,
    client.peer.getProfileEditorState(client.profileId).guard,
  );
  await installPlugin(client, "cost-guard");
  await sleep(1500);
  const shot = (name, options) =>
    log(capture(run, join(out, name), { settle: 4, rows: 46, cellsOnly: true, ...options }));

  await sendMessage(client, "first question");
  await until("the warning notice", async () =>
    (await notices(client)).some((text) =>
      /^warning: .*51% of the session token limit/u.test(text),
    ),
  );
  await sendMessage(client, "second question");
  await sleep(1500);
  await until("the stop notice", async () =>
    (await notices(client)).some((text) => /^error: .*session token limit is reached/u.test(text)),
  );
  shot("cost-guard-1-notice.png");

  await sendMessage(client, "third question");
  const refused = (await transcript(client)).map((entry) => JSON.stringify(entry)).join("\n");
  check("the third turn was refused with the way out", refused.includes("/budget raise"));
  check(
    "the third turn never reached the model",
    !(await transcript(client)).some(
      (entry) =>
        JSON.stringify(entry).includes("third question") &&
        JSON.stringify(entry).includes("A short answer"),
    ),
  );

  await pluginCommand(client, "budget", "");
  const shown = await panel(client);
  check(
    "/budget lists today's spend by model and the limit's bar",
    shown.includes("fake-model") && shown.includes("Today") && shown.includes("102%"),
  );
  shot("cost-guard-2-budget.png");

  await viewAction(
    client,
    await until("the raise button", () => findAction(client, "cost-guard", /^raise$/u)),
    { kind: "press" },
  );
  await until("the raise to be noted", async () =>
    (await panel(client)).includes("Raised every limit"),
  );
  await sendMessage(client, "fourth question");
  const after = await transcript(client);
  check(
    "after the raise the next turn is answered",
    after.filter((entry) => JSON.stringify(entry).includes("A short answer.")).length >= 3,
  );
  shot("cost-guard-3-raised.png");
}
