// Plane end to end: guided setup in the client, /plane, a link shown in the status line, a model-staged
// state change, Post, the PATCH the fake server received.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  spawnHelper,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const KEY = "plane_api_qualify_key";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "my open items": {
    tool: "plane.item.list",
    args: { project: "WEB", assignee: "me", state: "started" },
  },
  "finish the header": {
    tool: "plane.item.update",
    args: { identifier: "WEB-1", state: "Done" },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function plane({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "plane-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-plane.mjs",
    { QUALIFY_PLANE_PORT: String(port), QUALIFY_PLANE_LOG: requests },
    "fake plane up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  try {
    const client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "plane");
    log("plugin installed");
    // Checkpoint 1: the guided form, filled in and submitted by typing, as a person would.
    shot("plane-1-setup.png", {
      keys: [
        "\x10",
        "Connect a work tracker",
        "\r",
        `http://127.0.0.1:${port}`,
        "\t",
        "acme",
        "\t",
        KEY,
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 25,
    });
    // Checkpoint 2: /plane groups my open items by state.
    await pluginCommand(client, "plane");
    await sleep(2500);
    shot("plane-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // Checkpoint 3: the model lists my items in progress; the result is a table card.
    await sendMessage(client, "list my open items");
    shot("plane-3-list.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    // Checkpoint 4: a link shows in the status line and is noted to the model.
    await pluginCommand(client, "plane", "link WEB-1");
    await sleep(2500);
    shot("plane-4-linked.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // Checkpoint 5: the model stages a state change; the card waits for Post.
    const turn = sendMessage(client, "please finish the header ticket");
    const staged = await until("the Post button", () =>
      findAction(client, "plane", /^approve-w\d+$/u),
    );
    shot("plane-5-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    // Checkpoint 6: Post sends the PATCH; the panel says so.
    await viewAction(client, (await findAction(client, "plane", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("plane-6-posted.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    check(
      "every request carried the stored key as X-API-Key and no Authorization header",
      served
        .split("\n")
        .filter((line) => /(GET|PATCH) \//u.test(line))
        .every((line) => line.includes("key=plane_api_...") && line.includes("authorization=-")),
    );
    check(
      "the fake server received the staged state change",
      served.includes("PATCH /api/v1/workspaces/acme/projects/p-web/work-items/i-1/") &&
        served.includes(JSON.stringify({ state: "s-done" })),
    );
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
  } finally {
    fake.stop();
  }
}
