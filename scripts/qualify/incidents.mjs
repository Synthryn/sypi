// PagerDuty incidents end to end: the guided "Connect an HTTP API" form (GET, POST and PUT destinations and a key the
// host sends as `Authorization: Token token=<key>`, the `Token token=` scheme),
// /incidents (open incidents with urgency and priority tags), an incident opened from its button (timeline, notes),
// who is on call, a model read of the list and of the on-call table, a model-staged acknowledge (approval card with the
// status change, Approve), a note typed in the panel (card with the exact text, Approve), a resolve card Discarded, and
// the requests the fake server received. Captures at the three sizes and in the light theme.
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
import * as f from "../../plugins/incidents/test/fixtures.ts";

const KEY = "qualify-pd-key-1234";
const NOTE = "Rolled back the 14:02 deploy; error rate is falling.";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "list the open incidents": { tool: "incidents_read", args: { kind: "incidents" } },
  "who is on call": { tool: "incidents_read", args: { kind: "oncall" } },
  "acknowledge the checkout incident": {
    tool: "incidents_update",
    args: { id: f.INCIDENT.id, action: "acknowledge" },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function incidents({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "pagerduty-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-pagerduty.mjs",
    { QUALIFY_PAGERDUTY_PORT: String(port), QUALIFY_PAGERDUTY_LOG: requests },
    "fake pagerduty up",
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
    await installPlugin(client, "incidents");
    log("plugin installed");
    // The API root is a package setting (the real one is api.pagerduty.com); the guided form keeps it.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-incidents",
          packageId: "incidents",
          value: { baseUrl: `http://127.0.0.1:${port}`, from: "jarod@acme.test" },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // PagerDuty wants `Authorization: Token token=<key>`: the `Token token=` scheme makes that from the typed key.
    const settings = join(run.home, "config", "settings.toml");
    appendFileSync(settings, '[httpSetup]\ndefaultScheme = "Token token="\n');
    shot("incidents-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}`,
        "\t",
        "pagerduty",
        "\t",
        KEY,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "incidents");
    await sleep(2500);
    shot("incidents-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("the first incident button", () => findAction(client, "incidents", /^open:0$/u)),
      { kind: "press" },
    );
    await sleep(2500);
    shot("incidents-3-incident.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please list the open incidents");
    await sendMessage(client, "please tell me who is on call");
    shot("incidents-4-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const turn = sendMessage(client, "please acknowledge the checkout incident");
    const staged = await until("the Approve button", () =>
      findAction(client, "incidents", /^approve-w\d+$/u),
    );
    shot("incidents-5-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await viewAction(client, (await findAction(client, "incidents", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("incidents-6-acknowledged.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // A note typed in the panel: the card with the exact text, then Approve.
    await pluginCommand(client, "incidents", f.INCIDENT.id);
    await sleep(2500);
    await viewAction(
      client,
      await until("the note field", () => findAction(client, "incidents", /^compose$/u)),
      { kind: "input", text: NOTE },
    );
    await sleep(1500);
    shot("incidents-7-note-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("Approve", () => findAction(client, "incidents", /^approve-w\d+$/u)),
      { kind: "press" },
    );
    await sleep(2000);
    // The same surfaces at phone and small-terminal sizes, then in the light theme.
    const sizes = {
      "150x44": { cols: 150, rows: 44 },
      "80x24": { cols: 80, rows: 24 },
      "45x60": { cols: 45, rows: 60 },
    };
    const shots = (name) => {
      for (const [size, box] of Object.entries(sizes))
        shot(`incidents-${name}-${size}.png`, {
          ...box,
          settle: 2.5,
          cellsOnly: true,
          timeout: 40,
        });
    };
    await pluginCommand(client, "incidents");
    await sleep(2500);
    shots("8-list");
    await pluginCommand(client, "incidents", f.ACKED.id);
    await sleep(2500);
    await viewAction(
      client,
      await until("the Resolve button", () => findAction(client, "incidents", /^resolve$/u)),
      { kind: "press" },
    );
    await sleep(1500);
    shots("9-resolve-card");
    await viewAction(
      client,
      await until("Discard", () => findAction(client, "incidents", /^discard-w\d+$/u)),
      { kind: "press" },
    );
    await pluginCommand(client, "incidents", "oncall");
    await sleep(2500);
    shots("10-oncall");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "incidents");
    await sleep(2500);
    shots("11-list-paper");
    await pluginCommand(client, "incidents", f.INCIDENT.id);
    await sleep(2500);
    shots("12-incident-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST|PUT) \//u.test(line));
    check(
      "every request carried the stored key as `Token token=`, set by the host, and the versioned Accept",
      lines.length > 0 &&
        lines.every(
          (line) =>
            line.includes("authorization=Token token=...") &&
            line.includes("accept=application/vnd.pagerduty+json;version=2"),
        ),
    );
    check(
      "the open incidents were read with both statuses, and the on-calls by GET",
      served.includes("GET /incidents?statuses%5B%5D=triggered&statuses%5B%5D=acknowledged") &&
        served.includes(`GET /incidents/${f.INCIDENT.id}/log_entries?`) &&
        served.includes("GET /oncalls?"),
    );
    check(
      "the acknowledge was PUT once with the status and the From header, the discarded resolve never",
      served.split(`PUT /incidents/${f.INCIDENT.id} `).length === 2 &&
        served.includes(
          'body={"incident":{"type":"incident_reference","status":"acknowledged"}}',
        ) &&
        !served.includes(`PUT /incidents/${f.ACKED.id}`) &&
        lines
          .filter((line) => line.includes("PUT "))
          .every((line) => line.includes("from=jarod@acme.test")),
    );
    check(
      "the fake server received the typed note with the exact text, and a read carried no From",
      served.includes(`POST /incidents/${f.INCIDENT.id}/notes`) &&
        served.includes(`body={"note":{"content":${JSON.stringify(NOTE)}}}`) &&
        lines.filter((line) => line.includes("GET ")).every((line) => line.includes("from=-")),
    );
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
    check(
      "the key never reached the model",
      !(await transcript(client)).some((entry) => String(entry.content).includes("qualify-pd-key")),
    );
  } finally {
    fake.stop();
  }
}
