// Confluence end to end: the guided "Connect an HTTP API" form typed in the client with the `basic` scheme
// (email and API token; GET, POST, PUT and the other destinations; the host sends Basic authentication),
// /confluence (latest pages), a page opened as Markdown, spaces, model search and read cards, a model-staged
// append and a model-staged child page (each an approval card showing the exact Markdown, Post), and the
// requests the fake server received (user, masked credential, bodies).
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

const EMAIL = "qa@example.com";
const TOKEN = "ATATT-qualify-token";
const PAGE = "1001";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "find the roadmap": { tool: "confluence_search", args: { query: "road" } },
  "read the roadmap": { tool: "confluence_read", args: { id: PAGE } },
  "add release notes": {
    tool: "confluence_write",
    args: {
      mode: "append",
      id: PAGE,
      markdown:
        "## Release notes\n\n- [x] Search\n- [ ] Tables\n\n| Item | State |\n| --- | --- |\n| Search | done |",
    },
  },
  "make a plan page": {
    tool: "confluence_write",
    args: {
      mode: "create",
      space: "ENG",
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

export async function confluence({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "confluence-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-confluence.mjs",
    { QUALIFY_CONFLUENCE_PORT: String(port), QUALIFY_CONFLUENCE_LOG: requests },
    "fake confluence up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  const settings = join(run.home, "config", "settings.toml");
  // The form opens on the `basic` scheme: one more field (the email) before the token.
  writeFileSync(
    settings,
    `${readFileSync(settings, "utf8")}[httpSetup]\ndefaultScheme = "basic"\n`,
  );
  let client;
  try {
    client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "confluence");
    log("plugin installed");
    shot("confluence-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}`,
        "\t",
        "confluence",
        "\t",
        EMAIL,
        "\t",
        TOKEN,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "confluence");
    await sleep(2500);
    shot("confluence-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    const open = await until("the Open button", () =>
      findAction(client, "confluence", /^open:0$/u),
    );
    await viewAction(client, open, { kind: "press" });
    await sleep(2500);
    shot("confluence-3-page.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please find the roadmap");
    shot("confluence-4-search.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please read the roadmap");
    shot("confluence-5-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const appended = sendMessage(client, "please add release notes");
    await until("the append Post button", () =>
      findAction(client, "confluence", /^approve-w\d+$/u),
    );
    shot("confluence-6-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await viewAction(client, await findAction(client, "confluence", /^approve-w\d+$/u), {
      kind: "press",
    });
    await appended;
    await sleep(1500);
    const created = sendMessage(client, "please make a plan page");
    await until("the create Post button", () =>
      findAction(client, "confluence", /^approve-w\d+$/u),
    );
    await viewAction(client, await findAction(client, "confluence", /^approve-w\d+$/u), {
      kind: "press",
    });
    await created;
    await sleep(1500);
    shot("confluence-7-posted.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // The same surfaces at desktop and phone sizes, then in the light theme.
    const sizes = { "150x44": { cols: 150, rows: 44 }, "45x60": { cols: 45, rows: 60 } };
    const shots = (name) => {
      for (const [size, box] of Object.entries(sizes))
        shot(`confluence-${name}-${size}.png`, {
          ...box,
          settle: 2.5,
          cellsOnly: true,
          timeout: 40,
        });
    };
    await pluginCommand(client, "confluence", "spaces");
    await sleep(2500);
    shots("8-spaces");
    await pluginCommand(client, "confluence", PAGE);
    await sleep(2500);
    await viewAction(
      client,
      await until("the New subpage button", () =>
        findAction(client, "confluence", /^create-here$/u),
      ),
      { kind: "press" },
    );
    await sleep(2000);
    shots("9-compose");
    await viewAction(
      client,
      await until("Cancel", () => findAction(client, "confluence", /^cancel$/u)),
      { kind: "press" },
    );
    await pluginCommand(client, "confluence", "road");
    await sleep(2500);
    shots("10-results");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    shots("11-results-paper");
    await pluginCommand(client, "confluence", PAGE);
    await sleep(2500);
    shots("12-page-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST|PUT) \//u.test(line));
    check(
      "every request carried Basic credentials for the typed email, and none was refused",
      lines.length > 0 &&
        lines.every(
          (line) => line.includes("authorization=Basic...") && line.includes(`user=${EMAIL}`),
        ),
    );
    check(
      "the page was read by GET as storage format",
      served.includes(`GET /wiki/api/v2/pages/${PAGE}?body-format=storage`),
    );
    check(
      "the fake server received the staged append as the next version with the old body kept",
      served.includes(`PUT /wiki/api/v2/pages/${PAGE}`) &&
        served.includes('"version":{"number":8') &&
        served.includes("Release notes") &&
        served.includes("Release roadmap"),
    );
    check(
      "the fake server received the staged child page",
      served.includes("POST /wiki/api/v2/pages") &&
        served.includes("Launch plan") &&
        served.includes(`"parentId":"${PAGE}"`),
    );
    check(
      "the tool results told the model `posted`",
      (await transcript(client)).filter(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ).length >= 2,
    );
  } finally {
    fake.stop();
  }
}
