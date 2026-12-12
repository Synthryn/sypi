// GitHub end to end: guided "Connect a Git API" in the client, /pr, a model-staged comment, Post, posted card.
// The fake server's host is a loopback address, so the plugin's CLI login check fails for it and the
// stored token's destinations are used, whatever the machine running this has signed in.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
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

const TOKEN = "secret-token-123";
const COMMENT = "Rebased; ready for another look.";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "comment on 7": {
    tool: "github.pr.comment",
    args: { repository: "acme/app", number: 7, body: COMMENT },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function github({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "github-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-github.mjs",
    { QUALIFY_GITHUB_PORT: String(port), QUALIFY_GITHUB_LOG: requests },
    "fake github up",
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
    await installPlugin(client, "github");
    log("plugin installed");
    // Checkpoint 1: the guided form (API recipe), filled in and submitted by typing, as a person would.
    shot("github-1-setup.png", {
      keys: [
        "\x10",
        "Connect a Git API",
        "\r",
        `http://127.0.0.1:${port}`,
        "\t",
        "acme/app",
        "\t",
        "7",
        "\t",
        TOKEN,
        "\t",
        "\r",
      ],
      settle: 2.5,
    });
    // Checkpoint 2: /pr names a pull request; its card shows checks, review comments and files.
    await pluginCommand(client, "pr", "acme/app 7");
    await sleep(2500);
    shot("github-2-pr.png", { settle: 2.5, cellsOnly: true });
    // Checkpoint 3: the model stages a comment; the card waits for Post.
    const turn = sendMessage(client, "please comment on 7");
    const staged = await until("the Post button", () =>
      findAction(client, "github", /^approve-w\d+$/u),
    );
    shot("github-3-staged.png", { settle: 2, cellsOnly: true, timeout: 20 });
    // Checkpoint 4: Post sends the staged request; the card says so.
    await viewAction(client, (await findAction(client, "github", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("github-4-posted.png", { settle: 2.5, cellsOnly: true });
    shot("github-5-transcript.png", { settle: 3, rows: 80, cellsOnly: true });
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    check(
      "the card was drawn from authenticated GETs with a User-Agent",
      served.includes("GET /repos/acme/app/pulls/7 auth=token") &&
        served.includes("ua=sypi-github") &&
        served.includes("GET /repos/acme/app/pulls/7/comments"),
    );
    check(
      "the fake server received the staged comment",
      served.includes("POST /repos/acme/app/issues/7/comments auth=token") &&
        served.includes(JSON.stringify({ body: COMMENT })),
    );
    check(
      "the tool result told the model `posted`",
      (await transcript(client)).some(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ),
    );
  } finally {
    await fake.stop();
  }
}
