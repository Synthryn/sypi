// Asana end to end: the guided "Connect an HTTP API" form (GET, POST and PUT destinations at the API folder and a
// personal access token the host sends as `Authorization: Bearer <token>`), /asana (my tasks, overdue in red), a task
// opened from its button (notes, subtasks, comments), the projects and a project's tasks, a model read of the task list
// and of the projects (table cards), a model-staged complete (approval card with the exact body, Approve), a comment
// typed in the panel (card with the exact text, Approve), a new task typed in the panel, a reopen that is Discarded,
// and the requests the fake server received. Captures at the three sizes and in the light theme.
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
import * as f from "../../plugins/asana/test/fixtures.ts";

const KEY = "qualify-asana-pat-1234";
const COMMENT = "Rolled back the 14:02 deploy; error rate is falling.";
const NEW_TASK = "Draft the incident summary";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "list my tasks": { tool: "asana_read", args: { kind: "tasks" } },
  "list the projects": { tool: "asana_read", args: { kind: "projects" } },
  "complete the checkout task": {
    tool: "asana_update",
    args: { action: "complete", id: f.TASK.gid },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function asana({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "asana-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-asana.mjs",
    { QUALIFY_ASANA_PORT: String(port), QUALIFY_ASANA_LOG: requests },
    "fake asana up",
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
    await installPlugin(client, "asana");
    log("plugin installed");
    // Saving the profile keeps the fake model selected for the client the captures attach.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-asana",
          packageId: "asana",
          value: { baseUrl: `http://127.0.0.1:${port}/api/1.0` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // The guided form's address is the API folder; the default bearer scheme sends the token as `Bearer <token>`.
    shot("asana-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}/api/1.0/`,
        "\t",
        "asana",
        "\t",
        KEY,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "asana");
    await sleep(2500);
    shot("asana-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("the first task button", () => findAction(client, "asana", /^open:0$/u)),
      { kind: "press" },
    );
    await sleep(2500);
    shot("asana-3-task.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please list my tasks");
    await sendMessage(client, "please list the projects");
    shot("asana-4-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const turn = sendMessage(client, "please complete the checkout task");
    const staged = await until("the Approve button", () =>
      findAction(client, "asana", /^approve-w\d+$/u),
    );
    shot("asana-5-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await viewAction(client, (await findAction(client, "asana", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("asana-6-completed.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // A comment typed in the panel on an open task: the card with the exact text, then Approve.
    await pluginCommand(client, "asana", f.TASK.gid);
    await sleep(2500);
    await viewAction(
      client,
      await until("the comment field", () => findAction(client, "asana", /^compose$/u)),
      { kind: "input", text: COMMENT },
    );
    await sleep(1500);
    shot("asana-7-comment-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("Approve", () => findAction(client, "asana", /^approve-w\d+$/u)),
      { kind: "press" },
    );
    await sleep(2000);
    // A new task typed in the list's field.
    await pluginCommand(client, "asana", "tasks");
    await sleep(2500);
    await viewAction(
      client,
      await until("the new task field", () => findAction(client, "asana", /^compose$/u)),
      { kind: "input", text: NEW_TASK },
    );
    await sleep(1500);
    await viewAction(
      client,
      await until("Approve", () => findAction(client, "asana", /^approve-w\d+$/u)),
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
        shot(`asana-${name}-${size}.png`, { ...box, settle: 2.5, cellsOnly: true, timeout: 40 });
    };
    await pluginCommand(client, "asana");
    await sleep(2500);
    shots("8-list");
    await pluginCommand(client, "asana", "projects");
    await sleep(2500);
    shots("9-projects");
    await pluginCommand(client, "asana", `project ${f.LAUNCH.gid}`);
    await sleep(2500);
    shots("10-project");
    await pluginCommand(client, "asana", f.DONE.gid);
    await sleep(2500);
    await viewAction(
      client,
      await until("the Reopen button", () => findAction(client, "asana", /^reopen$/u)),
      { kind: "press" },
    );
    await sleep(1500);
    shots("11-reopen-card");
    await viewAction(
      client,
      await until("Discard", () => findAction(client, "asana", /^discard-w\d+$/u)),
      { kind: "press" },
    );
    await pluginCommand(client, "asana", f.TASK.gid);
    await sleep(2500);
    shots("12-task");
    const settings = join(run.home, "config", "settings.toml");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "asana");
    await sleep(2500);
    shots("13-list-paper");
    await pluginCommand(client, "asana", f.TASK.gid);
    await sleep(2500);
    shots("14-task-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST|PUT) \//u.test(line));
    check(
      "every request carried the stored token as a bearer, set by the host",
      lines.length > 0 && lines.every((line) => line.includes("authorization=Bearer ...")),
    );
    check(
      "my open tasks were read for the account's workspace with completed_since=now and the small field list",
      served.includes("GET /api/1.0/users/me") &&
        served.includes(
          `GET /api/1.0/tasks?assignee=me&workspace=${f.WORKSPACE.gid}&completed_since=now&opt_fields=`,
        ),
    );
    check(
      "the task was completed by one PUT with the exact body, the discarded reopen never",
      served.split(`PUT /api/1.0/tasks/${f.TASK.gid} `).length === 2 &&
        served.includes('body={"data":{"completed":true}}') &&
        !served.includes(`PUT /api/1.0/tasks/${f.DONE.gid}`),
    );
    check(
      "the fake server received the typed comment with the exact text",
      served.includes(`POST /api/1.0/tasks/${f.TASK.gid}/stories`) &&
        served.includes(`body={"data":{"text":${JSON.stringify(COMMENT)}}}`),
    );
    check(
      "the new task was POSTed once, assigned to me in the workspace",
      served.split("POST /api/1.0/tasks ").length === 2 &&
        served.includes(
          `body={"data":{"name":${JSON.stringify(NEW_TASK)},"workspace":"${f.WORKSPACE.gid}","assignee":"me"}}`,
        ),
    );
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
    check(
      "the token never reached the model",
      !(await transcript(client)).some((entry) =>
        String(entry.content).includes("qualify-asana-pat"),
      ),
    );
  } finally {
    fake.stop();
  }
}
