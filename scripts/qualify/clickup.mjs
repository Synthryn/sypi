// ClickUp end to end: the guided "Connect an HTTP API" form (GET, POST and PUT destinations at the API folder and a
// personal API token the host sends bare as `Authorization: <token>`, the `plain` scheme), /clickup (my tasks, overdue
// in red, status and priority tags), a task opened from its button (status buttons, due buttons, description,
// checklist, subtasks, comments), a model read of my tasks and of the workspaces (table cards), a model-staged status
// change (approval card with the exact body, Approve), a due date from a button, a comment typed in the panel and a
// new task typed in a list (cards with the exact request, Approve), a status change that is discarded, and the
// requests the fake server received. Captures at the sizes and in the light theme.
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
import * as f from "../../plugins/clickup/test/fixtures.ts";

const KEY = "qualify-clickup-pk-1234";
const COMMENT = "Rolled back the 14:02 deploy; error rate is falling.";
const NEW_TASK = "Draft the incident summary";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "list my tasks": { tool: "clickup_read", args: { kind: "my_tasks" } },
  "list the workspaces": { tool: "clickup_read", args: { kind: "teams" } },
  "move the checkout task": {
    tool: "clickup_update",
    args: { action: "status", id: f.TASK.id, status: "in review" },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function clickup({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "clickup-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-clickup.mjs",
    { QUALIFY_CLICKUP_PORT: String(port), QUALIFY_CLICKUP_LOG: requests, QUALIFY_CLICKUP_KEY: KEY },
    "fake clickup up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  const press = async (pattern, what) =>
    viewAction(client, await until(what, () => findAction(client, "clickup", pattern)), {
      kind: "press",
    });
  let client;
  try {
    client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "clickup");
    log("plugin installed");
    // Saving the profile keeps the fake model selected for the client the captures attach.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-clickup",
          packageId: "clickup",
          value: { baseUrl: `http://127.0.0.1:${port}/api/v2` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // ClickUp takes a personal token bare: the form starts at the plain scheme.
    const settings = join(run.home, "config", "settings.toml");
    writeFileSync(
      settings,
      `${readFileSync(settings, "utf8")}[httpSetup]\ndefaultScheme = "plain"\n`,
    );
    shot("clickup-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}/api/v2/`,
        "\t",
        "clickup",
        "\t",
        KEY,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "clickup");
    await sleep(2500);
    shot("clickup-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await press(/^open:0$/u, "the first task button");
    await sleep(2500);
    shot("clickup-3-task.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please list my tasks");
    await sendMessage(client, "please list the workspaces");
    shot("clickup-4-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const turn = sendMessage(client, "please move the checkout task to in review");
    await until("the Approve button", () => findAction(client, "clickup", /^approve-w\d+$/u));
    shot("clickup-5-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await press(/^approve-w\d+$/u, "Approve");
    await turn;
    await sleep(1500);
    shot("clickup-6-changed.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // A due date from a button on the open task, then Approve.
    await pluginCommand(client, "clickup", f.TASK.id);
    await sleep(2500);
    await press(/^due:1$/u, "the Tomorrow button");
    await sleep(1500);
    shot("clickup-7-due-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(/^approve-w\d+$/u, "Approve");
    await sleep(2000);
    // A comment typed in the panel: the card with the exact text, then Approve.
    await viewAction(
      client,
      await until("the comment field", () => findAction(client, "clickup", /^compose$/u)),
      { kind: "input", text: COMMENT },
    );
    await sleep(1500);
    shot("clickup-8-comment-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(/^approve-w\d+$/u, "Approve");
    await sleep(2000);
    // A new task typed in a list's field.
    await pluginCommand(client, "clickup", `list ${f.SPRINT.id}`);
    await sleep(2500);
    await viewAction(
      client,
      await until("the new task field", () => findAction(client, "clickup", /^compose$/u)),
      { kind: "input", text: NEW_TASK },
    );
    await sleep(1500);
    await press(/^approve-w\d+$/u, "Approve");
    await sleep(2000);
    // The same surfaces at phone and small-terminal sizes, then in the light theme.
    const sizes = {
      "150x44": { cols: 150, rows: 44 },
      "45x60": { cols: 45, rows: 60 },
    };
    const shots = (name) => {
      for (const [size, box] of Object.entries(sizes))
        shot(`clickup-${name}-${size}.png`, { ...box, settle: 2.5, cellsOnly: true, timeout: 40 });
    };
    await pluginCommand(client, "clickup", "mine");
    await sleep(2500);
    shots("9-mine");
    await pluginCommand(client, "clickup", "workspaces");
    await sleep(2500);
    shots("10-workspaces");
    await press(/^open:0$/u, "a workspace");
    await sleep(2500);
    shots("11-spaces");
    await press(/^open:0$/u, "a space");
    await sleep(2500);
    shots("12-lists");
    await pluginCommand(client, "clickup", `list ${f.LAUNCH.id}`);
    await sleep(2500);
    shots("13-list");
    await pluginCommand(client, "clickup", f.TODAY.id);
    await sleep(2500);
    await press(/^status:3$/u, "the blocked button");
    await sleep(1500);
    shots("14-status-card");
    await press(/^discard-w\d+$/u, "Discard");
    await pluginCommand(client, "clickup", f.TASK.id);
    await sleep(2500);
    shots("15-task");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "clickup", "mine");
    await sleep(2500);
    shots("16-mine-paper");
    await pluginCommand(client, "clickup", f.TASK.id);
    await sleep(2500);
    shots("17-task-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST|PUT) \//u.test(line));
    const tomorrow = Date.parse(
      `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T12:00:00Z`,
    );
    check(
      "every request carried the stored token bare (the plain scheme), set by the host",
      lines.length > 0 && lines.every((line) => line.includes("authorization=qualify...")),
    );
    check(
      "my open tasks were read for the account's workspace and user, soonest due first",
      served.includes("GET /api/v2/user") &&
        served.includes(
          `GET /api/v2/team/${f.TEAM.id}/task?assignees%5B%5D=${f.JAROD.id}&include_closed=false`,
        ),
    );
    check(
      "the status was changed by one PUT with the exact body, the discarded one never",
      served.split(`PUT /api/v2/task/${f.TASK.id} `).length === 3 &&
        served.includes('body={"status":"in review"}') &&
        !served.includes(`PUT /api/v2/task/${f.TODAY.id}`),
    );
    check(
      "the due date was sent as noon UTC without a time",
      served.includes(`body={"due_date":${tomorrow},"due_date_time":false}`),
    );
    check(
      "the fake server received the typed comment with the exact text",
      served.includes(`POST /api/v2/task/${f.TASK.id}/comment`) &&
        served.includes(`body={"comment_text":${JSON.stringify(COMMENT)},"notify_all":false}`),
    );
    check(
      "the new task was POSTed once to its list, assigned to me",
      served.split(`POST /api/v2/list/${f.SPRINT.id}/task `).length === 2 &&
        served.includes(`body={"name":${JSON.stringify(NEW_TASK)},"assignees":[${f.JAROD.id}]}`),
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
        String(entry.content).includes("qualify-clickup-pk"),
      ),
    );
  } finally {
    fake.stop();
  }
}
