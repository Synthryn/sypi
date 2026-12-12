// Slack end to end: the guided "Connect an HTTP API" form (a POST destination, no token), the token stored as a
// package secret, /slack, a model read and search (table cards), a staged post with the exact text and
// destination, Post, and the form the fake server received (token as a field, no Authorization header).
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
  SIZES,
  sendMessage,
  sleep,
  spawnHelper,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const TOKEN = "xoxb-qualify-token-1234";
const SUMMARY = "We shipped the release :tada:";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "read the general channel": {
    tool: "slack_read_channel",
    args: { channel: "general", limit: 5 },
  },
  "search for deploy": { tool: "slack_search", args: { query: "deploy", limit: 5 } },
  "tell the team we shipped": {
    tool: "slack_post",
    args: { channel: "general", text: SUMMARY },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function slack({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "slack-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-slack.mjs",
    { QUALIFY_SLACK_PORT: String(port), QUALIFY_SLACK_LOG: requests },
    "fake slack up",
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
    await installPlugin(client, "slack");
    log("plugin installed");
    // The endpoint is a package setting (the real one is slack.com/api); the guided form keeps it.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-slack",
          packageId: "slack",
          value: { endpoint: `http://127.0.0.1:${port}/api` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // The guided form, typed as a person would: address, name, no token, then Connect.
    shot("slack-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}/api`,
        "\t",
        "slack",
        "\t",
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    // The token is a package secret, kept by the host and read by the package per call.
    await client.rpc("client.plugin.secret.set", {
      origin: "local:sypi-slack",
      packageId: "slack",
      secretId: "token",
      name: "",
      value: TOKEN,
    });
    await pluginCommand(client, "slack");
    await sleep(2500);
    shot("slack-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "read the general channel");
    shot("slack-3-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "search for deploy");
    shot("slack-4-search.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const turn = sendMessage(client, "tell the team we shipped");
    const staged = await until("the Post button", () =>
      findAction(client, "slack", /^approve-w\d+$/u),
    );
    shot("slack-5-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await viewAction(client, (await findAction(client, "slack", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("slack-6-posted.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // The panel at every size, then in the light theme.
    const shots = (name) => {
      for (const [size, box] of Object.entries(SIZES))
        shot(`slack-${name}-${size}.png`, { ...box, settle: 2.5, cellsOnly: true, timeout: 40 });
    };
    await pluginCommand(client, "slack");
    await sleep(2500);
    shots("7-panel");
    const settings = join(run.home, "config", "settings.toml");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    shots("8-panel-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ POST \/api\//u.test(line));
    check(
      "every request carried the stored token as a form field and no Authorization header",
      lines.length > 0 &&
        lines.every(
          (line) => line.includes("token=xoxb-qual...") && line.includes("authorization=-"),
        ),
    );
    check(
      "the fake server received the staged message with the exact text",
      served.includes("POST /api/chat.postMessage") &&
        served.includes(`"text":${JSON.stringify(SUMMARY)}`),
    );
    check(
      "the read and the search reached Slack's methods",
      served.includes("/api/conversations.history") && served.includes("/api/search.messages"),
    );
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
    check(
      "the token never reached the model",
      !(await transcript(client)).some((entry) => String(entry.content).includes(TOKEN)),
    );
  } finally {
    await fake.stop();
  }
}
