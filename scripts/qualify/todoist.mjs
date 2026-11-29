// Todoist end to end: the guided "Connect an HTTP API" form (GET and POST destinations at the API folder and an API
// token the host sends as `Authorization: Bearer <token>`), /todoist (Today with overdue in red and p1..p3 tags), a
// task opened from its button (description, comments, priority, edit fields), a comment typed in the panel (card with
// the exact body, Approve), model reads of Today and the projects (table cards), a quick add typed in the panel with a
// natural-language due string, a model-staged batch (a todo list turned into three tasks behind one approval), a
// model-staged complete, a priority change, a due date edit that is Discarded, a complete and its reopen from the
// panel, and the requests the fake server received. Captures at 150x44 and 45x60, dark and Paper.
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
import * as f from "../../plugins/todoist/test/fixtures.ts";

const KEY = "qualify-todoist-token-1234";
const COMMENT = "Rolled back the 14:02 deploy; error rate is falling.";
const NEW_TASK = "Draft the incident summary";
const DUE = "tomorrow 5pm";
const BATCH = [
  { content: "Write the postmortem", priority: "p1" },
  { content: "Email the customers", due_string: "tomorrow" },
  { content: "Update the runbook", labels: ["calls"] },
];

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "show today": { tool: "todoist_read", args: { kind: "today" } },
  "list the projects": { tool: "todoist_read", args: { kind: "projects" } },
  "turn my todo list into tasks": {
    tool: "todoist_update",
    args: { action: "create_many", items: BATCH },
  },
  "complete the checkout task": {
    tool: "todoist_update",
    args: { action: "complete", id: f.TASK.id },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function todoist({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "todoist-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-todoist.mjs",
    { QUALIFY_TODOIST_PORT: String(port), QUALIFY_TODOIST_LOG: requests },
    "fake todoist up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  const press = async (pattern, what) => {
    await viewAction(client, await until(what, () => findAction(client, "todoist", pattern)), {
      kind: "press",
    });
    await sleep(1500);
  };
  const type = async (pattern, text, what) => {
    await viewAction(client, await until(what, () => findAction(client, "todoist", pattern)), {
      kind: "input",
      text,
    });
    await sleep(1500);
  };
  let client;
  try {
    client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "todoist");
    log("plugin installed");
    // Saving the profile keeps the fake model selected for the client the captures attach.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-todoist",
          packageId: "todoist",
          value: { baseUrl: `http://127.0.0.1:${port}/rest/v2` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // The guided form's address is the API folder; the default bearer scheme sends the token as `Bearer <token>`.
    shot("todoist-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}/rest/v2/`,
        "\t",
        "todoist",
        "\t",
        KEY,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "todoist", "today");
    await sleep(2500);
    shot("todoist-2-today.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await press(/^open:0$/u, "the first task button");
    shot("todoist-3-task.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    // A comment typed in the panel on the open task: the card with the exact body, then Approve.
    await type(/^compose$/u, COMMENT, "the comment field");
    shot("todoist-4-comment-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(/^approve-w\d+$/u, "Approve");
    await sendMessage(client, "please show today");
    await sendMessage(client, "please list the projects");
    shot("todoist-5-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    // Quick add: the Due field keeps the words for the next task, which Approve then creates with due_string.
    await pluginCommand(client, "todoist", "today");
    await sleep(2500);
    await type(/^quick-due$/u, DUE, "the due field");
    await type(/^compose$/u, NEW_TASK, "the new task field");
    shot("todoist-6-quick-add.png", { settle: 2, rows: 60, cellsOnly: true, timeout: 25 });
    await press(/^approve-w\d+$/u, "Approve");
    // The model turns a todo list into tasks behind one approval.
    const batch = sendMessage(client, "please turn my todo list into tasks");
    await until("the batch Approve button", () => findAction(client, "todoist", /^approve-w\d+$/u));
    shot("todoist-7-batch.png", { settle: 2, rows: 60, cellsOnly: true, timeout: 25 });
    await press(/^approve-w\d+$/u, "Approve");
    await batch;
    const turn = sendMessage(client, "please complete the checkout task");
    await until("the Approve button", () => findAction(client, "todoist", /^approve-w\d+$/u));
    shot("todoist-8-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await press(/^approve-w\d+$/u, "Approve");
    await turn;
    await sleep(1500);
    // A priority change, a due date edit that is discarded, and a complete reopened from the panel.
    await pluginCommand(client, "todoist", f.TODAY.id);
    await sleep(2500);
    await press(/^prio:1$/u, "the p1 button");
    await press(/^approve-w\d+$/u, "Approve");
    await pluginCommand(client, "todoist", f.NODUE.id);
    await sleep(2500);
    await type(/^edit-due$/u, "next monday", "the due field");
    await press(/^discard-w\d+$/u, "Discard");
    await pluginCommand(client, "todoist", f.LATER.id);
    await sleep(2500);
    await press(/^complete$/u, "Complete");
    await press(/^approve-w\d+$/u, "Approve");
    await press(/^undo:0$/u, "the reopen button");
    shot("todoist-9-reopen-card.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await press(/^approve-w\d+$/u, "Approve");
    // The same surfaces at desktop and phone sizes, then in the light theme.
    const sizes = {
      "150x44": { cols: 150, rows: 44 },
      "45x60": { cols: 45, rows: 60 },
    };
    // `only` limits a surface to one size: a run that takes too long loses its runtime.
    const shots = (name, only) => {
      for (const [size, box] of Object.entries(sizes).filter(
        ([key]) => only === undefined || key === only,
      ))
        shot(`todoist-${name}-${size}.png`, { ...box, settle: 2.5, cellsOnly: true, timeout: 40 });
    };
    await pluginCommand(client, "todoist", "today");
    await sleep(2500);
    shots("10-today");
    await pluginCommand(client, "todoist", "upcoming");
    await sleep(2500);
    shots("11-upcoming", "45x60");
    await pluginCommand(client, "todoist", "projects");
    await sleep(2500);
    shots("12-projects", "45x60");
    await pluginCommand(client, "todoist", "label urgent");
    await sleep(2500);
    shots("13-label", "45x60");
    await pluginCommand(client, "todoist", f.TODAY.id);
    await sleep(2500);
    shots("14-task");
    // The Paper theme, then the quick add with its due words on a card (left waiting: a press after a late capture is
    // refused by the runtime, and a card nobody approves sends nothing), then the dark theme again for the same card.
    const settings = join(run.home, "config", "settings.toml");
    const dark = readFileSync(settings, "utf8");
    writeFileSync(settings, `${dark}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "todoist", "today");
    await sleep(2500);
    shots("18-today-paper");
    await pluginCommand(client, "todoist", f.TODAY.id);
    await sleep(2500);
    shots("16-task-paper");
    await pluginCommand(client, "todoist", "today");
    await sleep(2500);
    await type(/^quick-due$/u, "friday 9am", "the due field");
    await type(/^compose$/u, "Book the venue", "the new task field");
    shots("17-quick-add-paper");
    writeFileSync(settings, dark);
    await sleep(1500);
    shots("15-quick-add");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST) \//u.test(line));
    check(
      "every request carried the stored token as a bearer, set by the host",
      lines.length > 0 && lines.every((line) => line.includes("authorization=Bearer ...")),
    );
    check(
      "Today was read with the filter and the projects for the row tags",
      served.includes("GET /rest/v2/tasks?filter=today%20%7C%20overdue") &&
        served.includes("GET /rest/v2/projects "),
    );
    check(
      "the comment was POSTed once with the task id and the exact text",
      served.split("POST /rest/v2/comments ").length === 2 &&
        served.includes(`body={"task_id":"${f.TASK.id}","content":${JSON.stringify(COMMENT)}}`),
    );
    check(
      "the quick add passed the due words through as due_string",
      served.includes(
        `body={"content":${JSON.stringify(NEW_TASK)},"due_string":${JSON.stringify(DUE)}}`,
      ),
    );
    check(
      "the batch created the three tasks in order, one request each",
      BATCH.every((one) => served.includes(`"content":${JSON.stringify(one.content)}`)) &&
        served.indexOf(BATCH[0].content) < served.indexOf(BATCH[1].content) &&
        served.indexOf(BATCH[1].content) < served.indexOf(BATCH[2].content) &&
        served.includes('body={"content":"Write the postmortem","priority":4}'),
    );
    check(
      "the task was completed by one POST to /close with no body",
      served.split(`POST /rest/v2/tasks/${f.TASK.id}/close `).length === 2 &&
        served.includes(`POST /rest/v2/tasks/${f.TASK.id}/close authorization=Bearer ... body=-`),
    );
    check(
      "the priority change sent only the priority; the discarded due edit never",
      served.includes(
        `POST /rest/v2/tasks/${f.TODAY.id} authorization=Bearer ... body={"priority":4}`,
      ) && !served.includes(`POST /rest/v2/tasks/${f.NODUE.id} `),
    );
    check("a quick add nobody approved sends nothing", !served.includes("Book the venue"));
    check(
      "the panel completed a task and reopened it",
      served.includes(`POST /rest/v2/tasks/${f.LATER.id}/close `) &&
        served.includes(`POST /rest/v2/tasks/${f.LATER.id}/reopen `),
    );
    check(
      "the tool results told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
    check(
      "the token never reached the model",
      !(await transcript(client)).some((entry) =>
        String(entry.content).includes("qualify-todoist-token"),
      ),
    );
  } finally {
    fake.stop();
  }
}
