// Notion end to end: the guided "Connect an HTTP API" form typed in the client (GET, POST and PATCH
// destinations and a Bearer token the host adds), /notion (latest pages), a page opened as Markdown, model
// search and read cards, a model-staged append and a model-staged create (each an approval card, Post),
// and the requests the fake server received (version header, masked token, request bodies).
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

const KEY = "secret_qualify_token";
const PAGE = "a1b2c3d4-0000-4000-8000-000000000001";
const DB = "a1b2c3d4-0000-4000-8000-0000000000d1";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "find the roadmap": { tool: "notion_search", args: { query: "road" } },
  "read the roadmap": { tool: "notion_read", args: { id: PAGE } },
  "add release notes": {
    tool: "notion_append",
    args: {
      id: PAGE,
      markdown:
        "## Release notes\n\n- [x] Search\n- [ ] Tables\n\n| Item | State |\n| --- | --- |\n| Search | done |",
    },
  },
  "make a plan page": {
    tool: "notion_create",
    args: {
      parent: PAGE,
      title: "Launch plan",
      markdown: "# Launch plan\n\n1. Ship\n2. Tell people",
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

export async function notion({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "notion-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-notion.mjs",
    { QUALIFY_NOTION_PORT: String(port), QUALIFY_NOTION_LOG: requests },
    "fake notion up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  const approve = async (what) => {
    const found = await until(what, () => findAction(client, "notion", /^approve-w\d+$/u));
    return found;
  };
  let client;
  try {
    client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "notion");
    log("plugin installed");
    // The API root is a package setting (the real one is api.notion.com); the guided form keeps it.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-notion",
          packageId: "notion",
          value: { baseUrl: `http://127.0.0.1:${port}` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    shot("notion-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}`,
        "\t",
        "notion",
        "\t",
        KEY,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "notion");
    await sleep(2500);
    shot("notion-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    const open = await until("the Open button", () => findAction(client, "notion", /^open:0$/u));
    await viewAction(client, open, { kind: "press" });
    await sleep(2500);
    shot("notion-3-page.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please find the roadmap");
    shot("notion-4-search.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please read the roadmap");
    shot("notion-5-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const appended = sendMessage(client, "please add release notes");
    await approve("the append Post button");
    shot("notion-6-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await viewAction(client, await findAction(client, "notion", /^approve-w\d+$/u), {
      kind: "press",
    });
    await appended;
    await sleep(1500);
    const created = sendMessage(client, "please make a plan page");
    await approve("the create Post button");
    await viewAction(client, await findAction(client, "notion", /^approve-w\d+$/u), {
      kind: "press",
    });
    await created;
    await sleep(1500);
    shot("notion-7-posted.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // The same surfaces at phone and small-terminal sizes, then in the light theme.
    const sizes = {
      "150x44": { cols: 150, rows: 44 },
      "80x24": { cols: 80, rows: 24 },
      "45x60": { cols: 45, rows: 60 },
    };
    const shots = (name) => {
      for (const [size, box] of Object.entries(sizes))
        shot(`notion-${name}-${size}.png`, { ...box, settle: 2.5, cellsOnly: true, timeout: 40 });
    };
    await pluginCommand(client, "notion", `db ${DB} Status=Done`);
    await sleep(2500);
    shots("8-db");
    await viewAction(
      client,
      await until("the New row button", () => findAction(client, "notion", /^create-here$/u)),
      { kind: "press" },
    );
    await sleep(2000);
    shots("9-compose");
    await viewAction(
      client,
      await until("Cancel", () => findAction(client, "notion", /^cancel$/u)),
      {
        kind: "press",
      },
    );
    await pluginCommand(client, "notion", "road");
    await sleep(2500);
    shots("10-results");
    const settings = join(run.home, "config", "settings.toml");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    shots("11-results-paper");
    await pluginCommand(client, "notion", `db ${DB}`);
    await sleep(2500);
    shots("12-db-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST|PATCH) \//u.test(line));
    check(
      "every request carried the stored token as a Bearer credential and the pinned version",
      lines.length > 0 &&
        lines.every(
          (line) =>
            line.includes("authorization=Bearer secr...") && line.includes("version=2022-06-28"),
        ),
    );
    check(
      "the page was read by GET (the page, then its blocks)",
      served.includes(`GET /v1/pages/${PAGE}`) &&
        served.includes(`GET /v1/blocks/${PAGE}/children?page_size=25`),
    );
    check(
      "the fake server received the staged append",
      served.includes(`PATCH /v1/blocks/${PAGE}/children`) && served.includes("Release notes"),
    );
    check(
      "the fake server received the staged page",
      served.includes("POST /v1/pages") && served.includes("Launch plan"),
    );
    check(
      "the tool results told the model `posted`",
      (await transcript(client)).filter(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ).length >= 2,
    );
  } finally {
    await fake.stop();
  }
}
