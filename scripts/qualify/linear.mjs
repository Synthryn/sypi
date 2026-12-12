// Linear end to end: the guided "Connect an HTTP API" form typed in the client (a POST destination and
// a Bearer token the host adds), /linear, a link shown in the status line, a model-staged state and
// description change with its diff, Post, and the mutation the fake server received.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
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
  spawnHelper,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const KEY = "lin_api_qualify_key";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "my open issues": {
    tool: "linear.issue.list",
    args: { team: "ENG", assignee: "me", state: "started" },
  },
  "finish the header": {
    tool: "linear.issue.update",
    args: {
      identifier: "ENG-1",
      state: "Done",
      description: "The header jumps on scroll.\nFixed in the layout.",
    },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function linear({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "linear-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-linear.mjs",
    { QUALIFY_LINEAR_PORT: String(port), QUALIFY_LINEAR_LOG: requests },
    "fake linear up",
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
    await installPlugin(client, "linear");
    log("plugin installed");
    // The endpoint is a package setting (the real one is api.linear.app); the guided form keeps it.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-linear",
          packageId: "linear",
          value: { endpoint: `http://127.0.0.1:${port}/graphql` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // Checkpoint 1: the guided form, typed as a person would: address, name, token, then Connect.
    shot("linear-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}`,
        "\t",
        "linear",
        "\t",
        KEY,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    // Checkpoint 2: /linear groups my open issues by state.
    await pluginCommand(client, "linear");
    await sleep(2500);
    shot("linear-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // Checkpoint 3: the model lists my issues in progress; the result is a table card.
    await sendMessage(client, "list my open issues");
    shot("linear-3-list.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    // Checkpoint 4: a link shows in the status line as a toned chip.
    await pluginCommand(client, "linear", "link ENG-1");
    await sleep(2500);
    shot("linear-4-linked.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // Checkpoint 5: the model stages a state and description change; the card shows the diff and waits for Post.
    const turn = sendMessage(client, "please finish the header ticket");
    const staged = await until("the Post button", () =>
      findAction(client, "linear", /^approve-w\d+$/u),
    );
    shot("linear-5-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    // Checkpoint 6: Post sends the mutation; the panel says so.
    await viewAction(client, (await findAction(client, "linear", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("linear-6-posted.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    check(
      "every request carried the stored key as a Bearer token",
      served
        .split("\n")
        .filter((line) => /^\S+ POST \/graphql/u.test(line))
        .every((line) => line.includes("authorization=Bearer lin_ap...")),
    );
    check(
      "the fake server received the staged issueUpdate",
      served.includes("POST /graphql") &&
        served.includes('"stateId":"s-done"') &&
        served.includes("Fixed in the layout."),
    );
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
  } finally {
    await fake.stop();
  }
}
