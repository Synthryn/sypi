// GitLab end to end: a git checkout whose origin is the fake server (project detection), the guided
// "Connect an HTTP API" form (GET and POST destinations and a personal access token the host sends as
// `Authorization: Bearer <token>`), /gitlab (merge requests of the detected project), a merge request opened
// from its button with its pipeline, a model read of a merge request and of the pipelines, a model-staged
// comment (approval card with the exact text, Post), a pipeline opened and a failed job retried from the
// panel (approval card, Post) and one discarded, and the requests the fake server received. Captures at the
// three sizes and in the light theme.
import { execFileSync } from "node:child_process";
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

const TOKEN = "glpat-qualify-token-1234";
const SUMMARY = "Looks good to me, merging once the pipeline is green.";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "read the login merge request": {
    tool: "gitlab_read",
    args: { kind: "merge_request", number: 12 },
  },
  "list the failed pipelines": {
    tool: "gitlab_read",
    args: { kind: "pipeline", status: "failed" },
  },
  "approve the merge request": {
    tool: "gitlab_comment",
    args: { kind: "merge_request", number: 12, body: SUMMARY },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function gitlab({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "gitlab-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-gitlab.mjs",
    { QUALIFY_GITLAB_PORT: String(port), QUALIFY_GITLAB_LOG: requests },
    "fake gitlab up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  try {
    // The checkout's origin is on the server the package will be connected to: the project is detected from it.
    const git = (...args) => execFileSync("git", args, { cwd: run.workspace, stdio: "ignore" });
    git("init", "-q");
    git("remote", "add", "origin", `http://127.0.0.1:${port}/acme/web.git`);
    const client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "gitlab");
    log("plugin installed");
    // The API root is a package setting (the real one is gitlab.com/api/v4); the guided form keeps it.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-gitlab",
          packageId: "gitlab",
          value: { baseUrl: `http://127.0.0.1:${port}/api/v4` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    // The form's default scheme is Bearer, which GitLab accepts for a personal access token.
    shot("gitlab-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}/api/v4`,
        "\t",
        "gitlab",
        "\t",
        TOKEN,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "gitlab");
    await sleep(2500);
    shot("gitlab-2-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("the first merge request button", () =>
        findAction(client, "gitlab", /^open:0$/u),
      ),
      { kind: "press" },
    );
    await sleep(2500);
    shot("gitlab-3-merge-request.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please read the login merge request");
    shot("gitlab-4-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please list the failed pipelines");
    shot("gitlab-5-pipelines.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const turn = sendMessage(client, "please approve the merge request");
    const staged = await until("the Post button", () =>
      findAction(client, "gitlab", /^approve-w\d+$/u),
    );
    shot("gitlab-6-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await viewAction(client, (await findAction(client, "gitlab", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("gitlab-7-posted.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // A failed job retried from the panel: the card, then Post.
    await pluginCommand(client, "gitlab", "pipelines 9001");
    await sleep(2500);
    shot("gitlab-8-pipeline.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("the Retry button", () => findAction(client, "gitlab", /^retry:1$/u)),
      { kind: "press" },
    );
    await sleep(1500);
    shot("gitlab-9-retry-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await viewAction(
      client,
      await until("Post", () => findAction(client, "gitlab", /^approve-w\d+$/u)),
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
        shot(`gitlab-${name}-${size}.png`, { ...box, settle: 2.5, cellsOnly: true, timeout: 40 });
    };
    await pluginCommand(client, "gitlab", "!12");
    await sleep(2500);
    shots("10-merge-request");
    await pluginCommand(client, "gitlab", "pipelines 9001");
    await sleep(2500);
    await viewAction(
      client,
      await until("the Retry button", () => findAction(client, "gitlab", /^retry:2$/u)),
      { kind: "press" },
    );
    await sleep(1500);
    shots("11-retry-card");
    await viewAction(
      client,
      await until("Discard", () => findAction(client, "gitlab", /^discard-w\d+$/u)),
      { kind: "press" },
    );
    const settings = join(run.home, "config", "settings.toml");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "gitlab", "!12");
    await sleep(2500);
    shots("12-merge-request-paper");
    await pluginCommand(client, "gitlab");
    await sleep(2500);
    shots("13-list-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST) \//u.test(line));
    check(
      "every request carried the stored token as `Bearer`, set by the host, and the package's User-Agent",
      lines.length > 0 &&
        lines.every(
          (line) => line.includes("authorization=Bearer glp...") && line.includes("ua=sypi-gitlab"),
        ),
    );
    check(
      "the project came from the checkout's origin remote",
      served.includes("GET /api/v4/projects/acme%2Fweb/merge_requests?"),
    );
    check(
      "the merge request, its diffs, notes and the pipelines were read by GET",
      served.includes("GET /api/v4/projects/acme%2Fweb/merge_requests/12 ") &&
        served.includes("/merge_requests/12/diffs?") &&
        served.includes("/merge_requests/12/notes?") &&
        served.includes("GET /api/v4/projects/acme%2Fweb/pipelines?") &&
        served.includes("/pipelines/9001/jobs?"),
    );
    check(
      "the fake server received the staged comment with the exact text",
      served.includes("POST /api/v4/projects/acme%2Fweb/merge_requests/12/notes") &&
        served.includes(`body={"body":${JSON.stringify(SUMMARY)}}`),
    );
    check(
      "the retried job was POSTed once, the discarded one never",
      served.split("POST /api/v4/projects/acme%2Fweb/jobs/77002/retry").length === 2 &&
        !served.includes("/jobs/77003/retry"),
    );
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
    check(
      "the token never reached the model",
      !(await transcript(client)).some((entry) => String(entry.content).includes("glpat-qualify")),
    );
  } finally {
    fake.stop();
  }
}
