// error-tracker end to end: the guided "Connect an HTTP API" form typed in the client (GET and PUT
// destinations and a Bearer token the host adds), /errors (unresolved issues grouped by project with
// counts), a model issue list, a model issue view whose stack trace maps onto a workspace file (the
// failing line marked in a code node) with an Open frame press, and a model-staged resolve with its
// preview, Post, and the PUT the fake server received.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const TOKEN = "sntrys_qualify_token";
const VIEWS_PY = [
  "def handler(request):",
  "    session = load()",
  "    # the cookie may be missing",
  '    return session["user"]',
  "",
].join("\n");

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "list the unresolved errors": {
    steps: [
      {
        tool: "errors.issue.list",
        args: { project: "web", environment: "production", release: "web@1.4.2" },
      },
    ],
    final: "Those are the unresolved errors.",
  },
  "look at the key error": {
    steps: [{ tool: "errors.issue.view", args: { issue: "WEB-1A" } }],
    final: "That is the stack trace.",
  },
  "resolve the key error": {
    steps: [{ tool: "errors.issue.update", args: { issue: "WEB-1A", status: "resolved" } }],
    final: "The issue is resolved.",
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/** The newest /errors panel as one JSON string. */
async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "errors",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function errorTracker({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "error-tracker-requests.log");
  writeFileSync(requests, "");
  mkdirSync(join(run.workspace, "src/app"), { recursive: true });
  writeFileSync(join(run.workspace, "src/app/views.py"), VIEWS_PY);
  const fake = await spawnHelper(
    "fake-error-tracker.mjs",
    { QUALIFY_ERRORS_PORT: String(port), QUALIFY_ERRORS_LOG: requests },
    "fake error tracker up",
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
    await installPlugin(client, "error-tracker");
    log("plugin installed");
    // The organization is a package setting; the guided form adds the destinations and keeps it.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-error-tracker",
          packageId: "error-tracker",
          value: { organization: "acme" },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // Checkpoint 1: the guided form, typed as a person would: address, name, token, then Connect.
    shot("error-tracker-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}`,
        "\t",
        "error-tracker",
        "\t",
        TOKEN,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    // Checkpoint 2: /errors groups the unresolved issues by project with counts.
    await pluginCommand(client, "errors");
    await sleep(2500);
    const listed = await view(client);
    check(
      "/errors groups issues by project with counts, the busiest first",
      listed.indexOf("api-gateway (1 issue · 1500 events)") > 0 &&
        listed.indexOf("web (2 issues · 420 events)") >
          listed.indexOf("api-gateway (1 issue · 1500 events)"),
    );
    shot("error-tracker-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // Checkpoint 3: the model lists the unresolved errors of one project, environment and release.
    await sendMessage(client, "please list the unresolved errors");
    shot("error-tracker-3-list.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    // Checkpoint 4: the model views the issue; the panel shows the failing line from the workspace file.
    await sendMessage(client, "please look at the key error");
    const opened = await view(client);
    check(
      "the issue view marks the failing line of the workspace file in a code node",
      opened.includes('"kind":"code"') &&
        opened.includes('> 4 |     return session[\\"user\\"]') &&
        opened.includes("src/app/views.py:4 in your workspace"),
    );
    check(
      "the panel offers to open the frame and to ask the agent to fix it",
      opened.includes("Open src/app/views.py:4") &&
        opened.includes("client:insert:Fix this error from web (WEB-1A, 412 events)"),
    );
    shot("error-tracker-4-issue.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("the open frame button", () => findAction(client, "errors", /^frame:0$/u)),
      { kind: "press" },
    );
    await until(
      "the editor answer",
      async () =>
        (await view(client)).includes("Opened src/app/views.py:4") ||
        (await view(client)).includes("No editor is available in your client: src/app/views.py:4"),
    );
    // Checkpoint 5: the model stages a resolve; the card shows the preview and waits for Post.
    const turn = sendMessage(client, "please resolve the key error");
    const staged = await until("the Post button", () =>
      findAction(client, "errors", /^approve-w\d+$/u),
    );
    check(
      "the staged card previews the status change",
      (await view(client)).includes("Status: unresolved → resolved"),
    );
    shot("error-tracker-5-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    // Checkpoint 6: Post sends the PUT; the panel says so.
    await viewAction(client, (await findAction(client, "errors", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("error-tracker-6-posted.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|PUT) \/api\/0\//u.test(line));
    check(
      "every request carried the stored token as a Bearer token",
      lines.length > 0 && lines.every((line) => line.includes("authorization=Bearer sntrys...")),
    );
    check(
      "the list asked for the project, environment and release the model named",
      served.includes("/issues/?") &&
        served.includes("environment=production") &&
        served.includes("release%3A%22web%401.4.2%22") &&
        served.includes("project=11"),
    );
    check(
      "the fake server received the staged PUT",
      served.includes("PUT /api/0/organizations/acme/issues/1001/") &&
        served.includes('{"status":"resolved"}'),
    );
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
  } finally {
    fake.stop();
  }
}
