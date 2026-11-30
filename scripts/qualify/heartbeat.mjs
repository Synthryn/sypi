// Heartbeat end to end: the checklist in the workspace, /heartbeat start, a quiet check-in (recorded, no
// notification, nothing posted), a check-in that needs attention (inbox notification and a post to the API
// connected through the guided "Connect an HTTP API" form), pause, and the panel at 150x44 and 45x60 (dark and Paper).
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  installPlugin,
  pluginCommand,
  SIZES,
  sleep,
  transcript,
  until,
  useFakeModel,
} from "./lib.mjs";

const ALERT = "Staging site returns 503 since 09:40.";

/** What the scripted model answers for each checklist. */
export const scripts = {
  "QUIET-RUN": { steps: [{ text: "HEARTBEAT_OK" }] },
  "ALERT-RUN": { steps: [{ text: ALERT }] },
};

async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "heartbeat",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function heartbeat({ run, out, model, log }) {
  const posted = [];
  const receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      posted.push({ method: req.method, type: req.headers["content-type"], body });
      res.end("ok");
    });
  });
  await new Promise((done) => receiver.listen(0, "127.0.0.1", done));
  const port = receiver.address().port;
  try {
    const checklist = join(run.workspace, "HEARTBEAT.md");
    writeFileSync(checklist, "- QUIET-RUN: is the staging site up?\n- are my open PRs green?\n");
    const client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "heartbeat");
    const { peer, profileId } = client;
    await peer.openProfileEditor(profileId);
    await peer.setPluginSettings(
      profileId,
      [
        {
          origin: "local:sypi-heartbeat",
          packageId: "heartbeat",
          value: { intervalMinutes: 15, postToApi: true, notify: "inbox" },
        },
      ],
      peer.getProfileEditorState(profileId)?.guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    log(
      capture(run, join(out, "heartbeat-1-connect.png"), {
        keys: [
          "\x10",
          "Connect an HTTP API",
          "\r",
          `http://127.0.0.1:${port}/hook`,
          "\t",
          "heartbeat",
          "\t",
          "\t",
          "\t",
          "\r",
        ],
        settle: 2.5,
        timeout: 90,
      }),
    );
    const shot = (name, options = {}) =>
      log(capture(run, join(out, name), { settle: 3, cellsOnly: true, timeout: 40, ...options }));

    await pluginCommand(client, "heartbeat");
    await sleep(2000);
    check(
      "before it is started the panel offers Start and asks for no wake",
      (await view(client)).includes('"Start"') && !(await view(client)).includes("wake:"),
    );
    shot("heartbeat-2-idle.png", { rows: 44, cols: 150 });

    await pluginCommand(client, "heartbeat", "start");
    check(
      "start asks the runtime to wake /heartbeat",
      /wake:\d+:heartbeat/u.test(await view(client)),
    );

    await pluginCommand(client, "heartbeat", "now");
    await until("the quiet check-in in the panel", async () =>
      (await view(client)).includes("Quiet"),
    );
    check("a quiet check-in posted nothing", posted.length === 0);
    check(
      "the model was asked for the quiet word and given the checklist",
      (await transcript(client)).some(
        (entry) => /HEARTBEAT_OK/u.test(entry.content) && /QUIET-RUN/u.test(entry.content),
      ),
    );

    writeFileSync(checklist, "- ALERT-RUN: is the staging site up?\n");
    await pluginCommand(client, "heartbeat", "now");
    await until("the alert in the panel", async () =>
      (await view(client)).includes("Needs attention"),
    );
    await until("the post to the connected API", async () => posted.length > 0, 20000);
    check(
      "the alert was posted as {text} to the connected address",
      posted.length === 1 &&
        posted[0].method === "POST" &&
        posted[0].body === JSON.stringify({ text: ALERT }),
    );
    const shots = (name) => {
      for (const [size, box] of Object.entries(SIZES))
        if (size === "150x44" || size === "45x60")
          shot(`heartbeat-${name}-${size}.png`, { ...box, timeout: 40 });
    };
    await pluginCommand(client, "heartbeat");
    await sleep(2000);
    shots("3-panel");
    await pluginCommand(client, "heartbeat", "pause");
    check(
      "paused: no wake and a Resume button",
      !(await view(client)).includes("wake:") && (await view(client)).includes('"Resume"'),
    );
    shot("heartbeat-4-paused.png", { rows: 44, cols: 150 });
    const settings = join(run.home, "config", "settings.toml");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    shots("5-panel-paper");
  } finally {
    receiver.close();
  }
}
