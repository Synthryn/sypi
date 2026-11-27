// Forgejo end to end: guided setup in the client, /pr, a model-staged comment, Post, posted card.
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
const COMMENT = "Looks good to me; merging after CI.";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "comment on 9": {
    tool: "forgejo.pr.comment",
    args: { repository: "acme/app", number: 9, body: COMMENT },
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function forgejo({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "forgejo-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-forgejo.mjs",
    { QUALIFY_FORGEJO_PORT: String(port), QUALIFY_FORGEJO_LOG: requests },
    "fake forgejo up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  // Each capture is bracketed in the server log, so requests a client attach causes can be told apart.
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  try {
    const client = await connect(run.state);
    await useFakeModel(client, model.provider);
    await installPlugin(client, "forgejo");
    log("plugin installed");
    // The sheet opens with its first field focused: the typed address lands there (not on Close).
    shot("forgejo-0-sheet.png", {
      keys: ["\x10", "Connect a Git host", "\r", `http://127.0.0.1:${port}`],
      settle: 2.5,
    });
    // Checkpoint 1: the guided form, filled in and submitted by typing, as a person would.
    shot("forgejo-1-setup.png", {
      keys: [
        "\x10",
        "Connect a Git host",
        "\r",
        `http://127.0.0.1:${port}`,
        "\t",
        "acme/app",
        "\t",
        "9",
        "\t",
        TOKEN,
        "\t",
        "\r",
      ],
      settle: 2.5,
    });
    // Checkpoint 2: /pr lists the pull requests the fake server returns.
    await pluginCommand(client, "pr");
    await sleep(2500);
    shot("forgejo-2-pr.png", { settle: 2.5, cellsOnly: true });
    // Checkpoint 3: the model stages a comment; the card waits for Post.
    const turn = sendMessage(client, "please comment on 9");
    const staged = await until("the Post button", () =>
      findAction(client, "forgejo", /^approve-w\d+$/u),
    );
    // The running spinner never lets the screen go quiet, so the capture ends at its own limit.
    shot("forgejo-3-staged.png", { settle: 2, cellsOnly: true, timeout: 20 });
    // Checkpoint 4: Post sends the staged request; the card says so.
    await viewAction(client, (await findAction(client, "forgejo", /^approve-w\d+$/u)) ?? staged, {
      kind: "press",
    });
    await turn;
    await sleep(1500);
    shot("forgejo-4-posted.png", { settle: 2.5, cellsOnly: true });
    // Checkpoint 5: a tall screen so the whole transcript (user message, tool card) is on show.
    shot("forgejo-5-transcript.png", { settle: 3, rows: 80, cellsOnly: true });
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    check(
      "the fake server received the staged comment",
      served.includes(`POST /api/v1/repos/acme/app/issues/9/comments auth=token`) &&
        served.includes(JSON.stringify({ body: COMMENT })),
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
