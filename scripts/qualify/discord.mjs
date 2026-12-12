// Discord end to end: the guided "Connect an HTTP API" form (GET and POST destinations and a token the host sends
// as `Authorization: Bot <token>`), /discord (channels and active threads), a channel and a thread opened
// from their buttons, a model read of the channel list and of a channel (table cards), a staged post with the
// exact text and the channel, Post, and the requests the fake server received (Authorization, JSON body with
// mentions suppressed). Captures at the three sizes and in the light theme.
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
import * as f from "../../plugins/discord/test/fixtures.ts";

const TOKEN = "qualify-token-1234";
const SUMMARY = "We shipped the release :tada: @everyone";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "list the channels": { tool: "discord_read_channel", args: {} },
  "read the general channel": {
    tool: "discord_read_channel",
    args: { channel: "general", limit: 5 },
  },
  "tell the team we shipped": {
    tool: "discord_post",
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

export async function discord({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "discord-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-discord.mjs",
    { QUALIFY_DISCORD_PORT: String(port), QUALIFY_DISCORD_LOG: requests },
    "fake discord up",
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
    await installPlugin(client, "discord");
    log("plugin installed");
    // The API root is a package setting (the real one is discord.com/api/v10); the guided form keeps it.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-discord",
          packageId: "discord",
          value: { endpoint: `http://127.0.0.1:${port}/api/v10` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // Discord wants `Authorization: Bot <token>`: the `Bot` scheme makes that header from the typed token.
    const settings = join(run.home, "config", "settings.toml");
    appendFileSync(settings, '[httpSetup]\ndefaultScheme = "Bot"\n');
    shot("discord-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}/api/v10`,
        "\t",
        "discord",
        "\t",
        TOKEN,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "discord");
    await sleep(2500);
    shot("discord-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("the #general button", () =>
        findAction(client, "discord", new RegExp(`^open:${f.GENERAL.id}$`, "u")),
      ),
      { kind: "press" },
    );
    await sleep(2500);
    shot("discord-3-channel.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("the thread button", () => findAction(client, "discord", /^thread:0$/u)),
      { kind: "press" },
    );
    await sleep(2500);
    shot("discord-4-thread.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please list the channels");
    await sendMessage(client, "please read the general channel");
    shot("discord-5-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const turn = sendMessage(client, "please tell the team we shipped");
    const staged = await until("the Post button", () =>
      findAction(client, "discord", /^approve-w\d+$/u),
    );
    shot("discord-6-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await viewAction(client, (await findAction(client, "discord", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("discord-7-posted.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // The same surfaces at phone and small-terminal sizes, then in the light theme.
    const sizes = {
      "150x44": { cols: 150, rows: 44 },
      "80x24": { cols: 80, rows: 24 },
      "45x60": { cols: 45, rows: 60 },
    };
    const shots = (name) => {
      for (const [size, box] of Object.entries(sizes))
        shot(`discord-${name}-${size}.png`, {
          ...box,
          settle: 2.5,
          cellsOnly: true,
          timeout: 40,
        });
    };
    await pluginCommand(client, "discord", `#general`);
    await sleep(2500);
    shots("8-channel");
    await pluginCommand(client, "discord", "post #general Release notes are up");
    await sleep(2000);
    shots("9-staged");
    await viewAction(
      client,
      await until("Discard", () => findAction(client, "discord", /^discard-w\d+$/u)),
      { kind: "press" },
    );
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "discord", "#general");
    await sleep(2500);
    shots("10-channel-paper");
    await pluginCommand(client, "discord");
    await sleep(2500);
    shots("11-channels-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST) \//u.test(line));
    check(
      "every request carried the stored `Bot` credential, set by the host, and a bot User-Agent",
      lines.length > 0 &&
        lines.every(
          (line) => line.includes("authorization=Bot qual...") && line.includes("ua=DiscordBot ("),
        ),
    );
    check(
      "the channel list and the messages were read by GET",
      served.includes("GET /api/v10/users/@me/guilds") &&
        served.includes(`GET /api/v10/guilds/${f.ACME.id}/channels`) &&
        served.includes(`GET /api/v10/channels/${f.GENERAL.id}/messages?limit=`) &&
        served.includes(`GET /api/v10/channels/${f.THREAD_CHANNEL.id}/messages?limit=`),
    );
    check(
      "the fake server received the staged post with the exact text and no mention allowed",
      served.includes(`POST /api/v10/channels/${f.GENERAL.id}/messages`) &&
        served.includes(`"content":${JSON.stringify(SUMMARY)}`) &&
        served.includes('"allowed_mentions":{"parse":[]}'),
    );
    check("the discarded post was never sent", !served.includes('Release notes are up"'));
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
    check(
      "the token never reached the model",
      !(await transcript(client)).some((entry) => String(entry.content).includes("qualify-token")),
    );
  } finally {
    await fake.stop();
  }
}
