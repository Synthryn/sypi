// Airtable end to end: the guided "Connect an HTTP API" form (GET, POST, PATCH and DELETE destinations at the API
// folder and a personal access token the host sends as `Authorization: Bearer <token>`), /airtable (the bases), a base's
// tables, a table's records as a table (cards on a narrow screen) with a second page by offset token, a record opened
// from its button, a search typed in the panel (filterByFormula), a model records read, a model-staged update
// (approval card with the exact request line and body, Approve), a new record typed in the panel, a delete from the
// record's Delete button that is Discarded, and a model-staged delete (Approve), and the requests the fake server
// received. Captures at 150x44 and 45x60, dark and Paper.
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
import * as f from "../../plugins/airtable/test/fixtures.ts";

const KEY = "qualify-airtable-pat-1234";
const AT = `${f.ACME.id} ${f.CONTACTS.id}`;
const CREATED = "Name: Jo Rivera\nScore: 61\nStatus: Lead";
const SEARCH = "contoso";
const FILL = "recFill0000000003";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "list the bases": { tool: "airtable_read", args: { kind: "bases" } },
  "list the contacts": {
    tool: "airtable_read",
    args: { kind: "records", base: f.ACME.id, table: f.CONTACTS.id, limit: 5, search: "northwind" },
  },
  "raise the score of ana": {
    tool: "airtable_update",
    args: {
      action: "update",
      base: f.ACME.id,
      table: f.CONTACTS.id,
      id: f.ANA.id,
      fields: [{ name: "Score", value: "90" }],
    },
  },
  "delete the filler contact": {
    tool: "airtable_update",
    args: { action: "delete", base: f.ACME.id, table: f.CONTACTS.id, id: FILL },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

const press = async (client, pattern, what = pattern.source) =>
  viewAction(client, await until(what, () => findAction(client, "airtable", pattern)), {
    kind: "press",
  });

export async function airtable({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "airtable-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-airtable.mjs",
    { QUALIFY_AIRTABLE_PORT: String(port), QUALIFY_AIRTABLE_LOG: requests },
    "fake airtable up",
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
    await installPlugin(client, "airtable");
    log("plugin installed");
    // Saving the profile keeps the fake model selected for the client the captures attach.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-airtable",
          packageId: "airtable",
          value: { baseUrl: `http://127.0.0.1:${port}/v0` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // The guided form's address is the API folder; the default bearer scheme sends the token as `Bearer <token>`.
    shot("airtable-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}/v0/`,
        "\t",
        "airtable",
        "\t",
        KEY,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "airtable");
    await sleep(2500);
    shot("airtable-2-bases.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await press(client, /^open:0$/u, "the first base button");
    await sleep(2500);
    shot("airtable-3-tables.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await press(client, /^open:0$/u, "the first table button");
    await sleep(2500);
    shot("airtable-4-records.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(client, /^next$/u, "Next");
    await sleep(2000);
    await press(client, /^prev$/u, "Prev");
    await sleep(2000);
    await press(client, /^open:0$/u, "the first record button");
    await sleep(2500);
    shot("airtable-5-record.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    // A search typed in the table's field.
    await pluginCommand(client, "airtable", AT);
    await sleep(2500);
    await viewAction(
      client,
      await until("the search field", () => findAction(client, "airtable", /^search$/u)),
      { kind: "input", text: SEARCH },
    );
    await sleep(2000);
    shot("airtable-6-search.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please list the bases");
    await sendMessage(client, "please list the contacts");
    shot("airtable-7-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const turn = sendMessage(client, "please raise the score of ana");
    await until("the Approve button", () => findAction(client, "airtable", /^approve-w\d+$/u));
    shot("airtable-8-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await press(client, /^approve-w\d+$/u, "Approve");
    await turn;
    await sleep(1500);
    shot("airtable-9-updated.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // A new record typed in the table's field: the card with the exact body, then Approve.
    await pluginCommand(client, "airtable", AT);
    await sleep(2500);
    await viewAction(
      client,
      await until("the new record field", () => findAction(client, "airtable", /^compose$/u)),
      { kind: "input", text: CREATED },
    );
    await sleep(1500);
    shot("airtable-10-create-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(client, /^approve-w\d+$/u, "Approve");
    await sleep(2000);
    // Delete from the record's button is a card; Discard sends nothing.
    await pluginCommand(client, "airtable", `${AT} ${f.BO.id}`);
    await sleep(2500);
    await press(client, /^delete$/u, "Delete");
    await sleep(1500);
    shot("airtable-11-delete-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(client, /^discard-w\d+$/u, "Discard");
    await sleep(1500);
    // A model-staged delete, Approved.
    const removal = sendMessage(client, "please delete the filler contact");
    await until("the Approve button", () => findAction(client, "airtable", /^approve-w\d+$/u));
    await press(client, /^approve-w\d+$/u, "Approve");
    await removal;
    await sleep(1500);
    // The same surfaces at desktop and phone sizes, then in the light theme.
    const sizes = { "150x44": { cols: 150, rows: 44 }, "45x60": { cols: 45, rows: 60 } };
    const shots = (name) => {
      for (const [size, box] of Object.entries(sizes))
        shot(`airtable-${name}-${size}.png`, { ...box, settle: 2.5, cellsOnly: true, timeout: 40 });
    };
    await pluginCommand(client, "airtable");
    await sleep(2500);
    shots("12-bases");
    await pluginCommand(client, "airtable", AT);
    await sleep(2500);
    shots("13-records");
    await pluginCommand(client, "airtable", `${AT} ${f.ANA.id}`);
    await sleep(2500);
    shots("14-record");
    const settings = join(run.home, "config", "settings.toml");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "airtable", AT);
    await sleep(2500);
    shots("15-records-paper");
    await pluginCommand(client, "airtable", `${AT} ${f.ANA.id}`);
    await sleep(2500);
    shots("16-record-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served
      .split("\n")
      .filter((line) => /^\S+ (GET|POST|PATCH|DELETE) \//u.test(line));
    check(
      "every request carried the stored token as a bearer, set by the host",
      lines.length > 0 && lines.every((line) => line.includes("authorization=Bearer ...")),
    );
    check(
      "the records were asked for by id with a page of eight and only the shown columns",
      served.includes(
        `GET /v0/${f.ACME.id}/${f.CONTACTS.id}?pageSize=8&fields%5B%5D=Name&fields%5B%5D=Email&fields%5B%5D=Company&fields%5B%5D=Status`,
      ),
    );
    check(
      "the next page was asked for with the offset token the server gave, slash encoded",
      served.includes("&offset=itr8%2FrecFill0000000004"),
    );
    check(
      "the search went out as a filterByFormula over the table's fields",
      served.includes("filterByFormula=OR(FIND(%22contoso%22%2CLOWER(%7BName%7D%26%22%22))"),
    );
    check(
      "the record was updated by one PATCH with the exact body",
      served.split(`PATCH /v0/${f.ACME.id}/${f.CONTACTS.id}/${f.ANA.id} `).length === 2 &&
        served.includes('body={"fields":{"Score":90}}'),
    );
    check(
      "the typed record was POSTed once with typed values",
      served.split(`POST /v0/${f.ACME.id}/${f.CONTACTS.id} `).length === 2 &&
        served.includes('body={"fields":{"Name":"Jo Rivera","Score":61,"Status":"Lead"}}'),
    );
    check(
      "the model's delete was sent once; the discarded one never",
      served.split(`DELETE /v0/${f.ACME.id}/${f.CONTACTS.id}/${FILL} `).length === 2 &&
        !served.includes(`DELETE /v0/${f.ACME.id}/${f.CONTACTS.id}/${f.BO.id}`),
    );
    check(
      "the tool results told the model `posted`",
      (await transcript(client)).filter(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ).length >= 2,
    );
    check(
      "the token never reached the model",
      !(await transcript(client)).some((entry) =>
        String(entry.content).includes("qualify-airtable-pat"),
      ),
    );
  } finally {
    fake.stop();
  }
}
