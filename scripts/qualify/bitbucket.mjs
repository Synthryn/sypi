// Bitbucket Cloud end to end: a git checkout whose origin is the fake server (repository detection), the guided
// "Connect an HTTP API" form typed in the client with the `basic` scheme (username and app password; GET, POST and
// DELETE destinations; the host sends Basic authentication), /bitbucket (pull requests with reviewers and build
// state, a second page), a pull request opened from its button, a model read of it and of the pipelines, a
// model-staged comment (approval card with the exact request and text, Send), an approval and a merge from the
// panel's buttons (a card each, one discarded), a pipeline opened and rerun (card, Send), and the requests the fake
// server received. Captures at the three sizes and in the light theme.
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
  SIZES,
  sendMessage,
  sleep,
  spawnHelper,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const USER = "ana-dev";
const SECRET = "bbpass-qualify-secret-1234";
const SUMMARY = "Looks good to me, merging once the build is green.";

/** The sizes the surfaces are captured at: wide, a small terminal and a phone in portrait. */
const SIZE_NAMES = ["150x44", "80x24", "45x60"];
const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "read the login pull request": {
    tool: "bitbucket_read",
    args: { kind: "pull_request", number: 12 },
  },
  "list the pipelines": {
    tool: "bitbucket_read",
    args: { kind: "pipeline" },
  },
  "comment on the pull request": {
    tool: "bitbucket_update",
    args: { action: "comment", number: 12, body: SUMMARY },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/** Presses the panel button whose node id matches, once it is there. */
const press = async (client, label, pattern) =>
  viewAction(client, await until(label, () => findAction(client, "bitbucket", pattern)), {
    kind: "press",
  });

export async function bitbucket({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "bitbucket-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-bitbucket.mjs",
    { QUALIFY_BITBUCKET_PORT: String(port), QUALIFY_BITBUCKET_LOG: requests },
    "fake bitbucket up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  const shots = (stem) => {
    for (const [size, box] of Object.entries(SIZES).filter(([key]) => SIZE_NAMES.includes(key)))
      shot(`bitbucket-${stem}-${size}.png`, {
        ...box,
        settle: 2.5,
        cellsOnly: true,
        timeout: 40,
      });
  };
  const settings = join(run.home, "config", "settings.toml");
  // The form opens on the `basic` scheme: one more field (the username) before the secret.
  writeFileSync(
    settings,
    `${readFileSync(settings, "utf8")}[httpSetup]\ndefaultScheme = "basic"\n`,
  );
  try {
    // The checkout's origin is on the server the package will be connected to: the repository is detected from it.
    const git = (...args) => execFileSync("git", args, { cwd: run.workspace, stdio: "ignore" });
    git("init", "-q");
    git("remote", "add", "origin", `http://127.0.0.1:${port}/acme/web.git`);
    const client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "bitbucket");
    log("plugin installed");
    // The API root is a package setting (the real one is api.bitbucket.org/2.0); the guided form keeps it.
    await client.peer.openProfileEditor(client.profileId);
    await client.peer.setPluginSettings(
      client.profileId,
      [
        {
          origin: "local:sypi-bitbucket",
          packageId: "bitbucket",
          value: { baseUrl: `http://127.0.0.1:${port}/2.0` },
        },
      ],
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    await client.peer.saveProfileEditor(
      client.profileId,
      client.peer.getProfileEditorState(client.profileId)?.guard,
    );
    shot("bitbucket-1-setup.png", {
      keys: [
        "\x10",
        "Connect an HTTP API",
        "\r",
        `http://127.0.0.1:${port}/2.0`,
        "\t",
        "bitbucket",
        "\t",
        USER,
        "\t",
        SECRET,
        "\t",
        "\t",
        "\r",
      ],
      settle: 2.5,
      timeout: 90,
    });
    await pluginCommand(client, "bitbucket");
    await sleep(2500);
    shots("2-list");
    await press(client, "the first pull request button", /^open:0$/u);
    await sleep(2500);
    shots("3-pull-request");
    await sendMessage(client, "please read the login pull request");
    shot("bitbucket-4-read.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await sendMessage(client, "please list the pipelines");
    shot("bitbucket-5-pipelines.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    const turn = sendMessage(client, "please comment on the pull request");
    await until("the Send button", () => findAction(client, "bitbucket", /^send-w\d+$/u));
    shot("bitbucket-6-staged.png", { settle: 2, cellsOnly: true, timeout: 25 });
    await press(client, "Send", /^send-w\d+$/u);
    await turn;
    await sleep(1500);
    shot("bitbucket-7-sent.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
    // Approve and merge from the panel's buttons: a card each; the merge is discarded first, then sent.
    await pluginCommand(client, "bitbucket", "#12");
    await sleep(2500);
    await press(client, "Approve", /^act:approve$/u);
    await sleep(1500);
    shot("bitbucket-8-approve-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(client, "Send", /^send-w\d+$/u);
    await sleep(1500);
    await press(client, "Merge", /^act:merge$/u);
    await sleep(1500);
    await press(client, "Discard", /^discard-w\d+$/u);
    await sleep(1500);
    await press(client, "Merge", /^act:merge$/u);
    await sleep(1500);
    shot("bitbucket-9-merge-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(client, "Send", /^send-w\d+$/u);
    await sleep(2000);
    // A pipeline rerun from the panel: the card, then Send.
    await pluginCommand(client, "bitbucket", "pipelines 31");
    await sleep(2500);
    shot("bitbucket-10-pipeline.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(client, "Rerun", /^act:rerun$/u);
    await sleep(1500);
    shot("bitbucket-11-rerun-card.png", { settle: 2.5, rows: 60, cellsOnly: true, timeout: 25 });
    await press(client, "Send", /^send-w\d+$/u);
    await sleep(2000);
    // The same surfaces at phone and small-terminal sizes, then in the light theme.
    await pluginCommand(client, "bitbucket", "pipelines 31");
    await sleep(2500);
    shots("13-pipeline");
    await pluginCommand(client, "bitbucket", "repos");
    await sleep(2500);
    shots("14-repositories");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "bitbucket", "prs");
    await sleep(2500);
    shots("15-list-paper");
    await pluginCommand(client, "bitbucket", "#13");
    await sleep(2500);
    shots("16-pull-request-paper");
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    const lines = served.split("\n").filter((line) => /^\S+ (GET|POST|DELETE) \//u.test(line));
    check(
      "every request carried the stored credential as `Basic`, set by the host, with the username and the package's User-Agent",
      lines.length > 0 &&
        lines.every(
          (line) =>
            line.includes("authorization=Basic ...") &&
            line.includes(`user=${USER}`) &&
            line.includes("ua=sypi-bitbucket"),
        ),
    );
    check(
      "the repository came from the checkout's origin remote, and a list asked for small fields",
      served.includes("GET /2.0/repositories/acme/web/pullrequests?state=OPEN") &&
        served.includes("fields=next,size,values.id"),
    );
    check(
      "the pull request, its diffstat, comments and builds, and the pipelines were read by GET",
      served.includes("GET /2.0/repositories/acme/web/pullrequests/12?") &&
        served.includes("/pullrequests/12/diffstat?") &&
        served.includes("/pullrequests/12/comments?") &&
        served.includes("/pullrequests/12/statuses?") &&
        served.includes("GET /2.0/repositories/acme/web/pipelines/?") &&
        served.includes("/steps/?"),
    );
    check(
      "the fake server received the staged comment with the exact text",
      served.includes("POST /2.0/repositories/acme/web/pullrequests/12/comments") &&
        served.includes(`body={"content":{"raw":${JSON.stringify(SUMMARY)}}}`),
    );
    check(
      "the approval was POSTed once and the merge once (the discarded card sent nothing)",
      served.split("POST /2.0/repositories/acme/web/pullrequests/12/approve").length === 2 &&
        served.split("POST /2.0/repositories/acme/web/pullrequests/12/merge").length === 2,
    );
    check(
      "the rerun started a pipeline on the branch and commit of the failed one",
      served.includes("POST /2.0/repositories/acme/web/pipelines/ ") &&
        served.includes('"ref_name":"feature/login"') &&
        served.includes('"hash":"0123456789abcdef0123456789abcdef01234567"'),
    );
    check(
      "the tool result told the model `sent`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /sent/u.test(entry.content),
      ),
    );
    check(
      "the secret never reached the model",
      !(await transcript(client)).some((entry) => String(entry.content).includes("bbpass-qualify")),
    );
  } finally {
    fake.stop();
  }
}
