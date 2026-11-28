// Forgejo end to end: the guided "Connect a Git API" form typed in the client, /forge (pull requests, one
// pull request with its diff, reviews and checks), the commit status of HEAD in the status line, a model-staged
// comment and merge (each an approval card, Post), and the posted cards.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const SHA = "0123456789abcdef0123456789abcdef01234567";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

/** What the scripted model does for each prompt. */
export const scripts = {
  "comment on 9": {
    steps: [
      {
        tool: "forgejo.issue.comment",
        args: { repository: "acme/app", number: 9, body: COMMENT },
      },
    ],
    final: "The comment is posted.",
  },
  "merge 7": {
    steps: [{ tool: "forgejo.pr.merge", args: { repository: "acme/app", number: 7 } }],
    final: "The pull request is merged.",
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/** The newest /forge panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "forgejo",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function forgejo({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "forgejo-requests.log");
  writeFileSync(requests, "");
  // A checkout on branch feature/x whose origin is the fake server, so HEAD's checks have a repository.
  const dot = join(run.workspace, ".git");
  mkdirSync(join(dot, "refs", "heads", "feature"), { recursive: true });
  writeFileSync(
    join(dot, "config"),
    `[remote "origin"]\n\turl = http://127.0.0.1:${port}/acme/app.git\n`,
  );
  writeFileSync(join(dot, "HEAD"), "ref: refs/heads/feature/x\n");
  writeFileSync(join(dot, "refs", "heads", "feature", "x"), `${SHA}\n`);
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
    await useFakeModel(client, model);
    await installPlugin(client, "forgejo");
    log("plugin installed");
    // Checkpoint 1: the guided form (API recipe), filled in and submitted by typing, as a person would.
    shot("forgejo-1-setup.png", {
      keys: [
        "\x10",
        "Connect a Git API",
        "\r",
        `http://127.0.0.1:${port}/api/v1`,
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
    // The recipe's destinations cover the comment on 9; merging needs one directory destination for the
    // repository's other writes, added the way a user does it under Network destinations.
    const { peer, profileId, rpc } = client;
    const set = await rpc("client.network.destinations.set", {
      destination: {
        id: "forgejo-repo",
        credentialReference: "git-api",
        url: `http://127.0.0.1:${port}/api/v1/repos/acme/app/`,
        urlPrefix: true,
        method: "POST",
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
      },
    });
    const revision = set.destinations.find((entry) => entry.id === "forgejo-repo").revision;
    await peer.openProfileEditor(profileId);
    const current = (await peer.getPluginSettings(profileId)).find(
      (entry) => entry.packageId === "forgejo",
    );
    await peer.setPluginSettings(
      profileId,
      [
        {
          origin: current.origin,
          packageId: "forgejo",
          value: {
            ...current.value,
            writes: [
              ...current.value.writes,
              {
                destinationId: "forgejo-repo",
                destinationRevision: revision,
                url: `http://127.0.0.1:${port}/api/v1/repos/acme/app/`,
                urlPrefix: true,
              },
            ],
          },
        },
      ],
      peer.getProfileEditorState(profileId)?.guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
    // Checkpoint 2: /forge lists the pull requests and reads HEAD's checks for the status line.
    await pluginCommand(client, "forge");
    await sleep(2500);
    shot("forgejo-2-list.png", { settle: 2.5, cellsOnly: true });
    // Checkpoint 3: /forge pr 7: the card with chips, checks, files, one diff per file and the reviews.
    await pluginCommand(client, "forge", "pr 7");
    await sleep(2500);
    shot("forgejo-3-pull.png", { settle: 2.5, cellsOnly: true, rows: 70 });
    const card = await panel(client);
    check(
      "the card has a diff per file, the review and the checks",
      card.includes('"kind":"diff"') &&
        card.includes("Rename this to featureFlag.") &&
        card.includes("ci / test (push)"),
    );
    // Checkpoint 4: the model stages a comment; the card waits for Post.
    const comment = sendMessage(client, "please comment on 9");
    const staged = await until("the Post button", () =>
      findAction(client, "forgejo", /^approve-w\d+$/u),
    );
    // The running spinner never lets the screen go quiet, so the capture ends at its own limit.
    shot("forgejo-4-staged.png", { settle: 2, cellsOnly: true, timeout: 20 });
    await viewAction(client, (await findAction(client, "forgejo", /^approve-w1$/u)) ?? staged, {
      kind: "press",
    });
    await comment;
    // Checkpoint 5: the model stages a merge; its preview names the method and the checks.
    const merge = sendMessage(client, "please merge 7");
    await until("the merge card", async () =>
      (await panel(client)).includes("Approve: Merge pull request #7"),
    );
    shot("forgejo-5-merge.png", { settle: 2, cellsOnly: true, timeout: 20 });
    await viewAction(
      client,
      await until("Post for the merge", () => findAction(client, "forgejo", /^approve-w2$/u)),
      {
        kind: "press",
      },
    );
    await merge;
    await sleep(1500);
    shot("forgejo-6-merged.png", { settle: 2.5, cellsOnly: true, rows: 70 });
    const served = readFileSync(requests, "utf8");
    log(`approvals: ${JSON.stringify(client.approvals)}`);
    log(`fake server log:\n${served}`);
    check(
      "the card was drawn from authenticated GETs",
      served.includes("GET /api/v1/repos/acme/app/pulls/7 auth=token") &&
        served.includes("GET /api/v1/repos/acme/app/pulls/7/reviews") &&
        served.includes(`GET /api/v1/repos/acme/app/commits/${SHA}/status auth=token`),
    );
    check(
      "the fake server received the staged comment",
      served.includes("POST /api/v1/repos/acme/app/issues/9/comments auth=token") &&
        served.includes(JSON.stringify({ body: COMMENT })),
    );
    check(
      "the fake server received the merge pinned to the head commit that was shown",
      served.includes("POST /api/v1/repos/acme/app/pulls/7/merge auth=token") &&
        served.includes(`"Do":"merge"`) &&
        served.includes(`"head_commit_id":"${SHA}"`),
    );
    check(
      "the tool results told the model `posted`",
      (await transcript(client)).filter(
        (entry) => entry.kind === "tool" && /posted/u.test(entry.content),
      ).length >= 2,
    );
  } finally {
    fake.stop();
  }
}
