// Shell hooks end to end: four user-written hooks (a prompt hook, a pre-tool guard, a post-tool check and
// a turn-end marker) with their grants, a model that edits one file and tries another that the guard
// protects. The transcript and the /hooks panel (grants, last runs) are captured.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  until,
  useFakeModel,
} from "./lib.mjs";

const revision = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const NOTES = "# Notes\n\nfirst draft\n";
const LICENSE = "Licensed to someone\n";

export const scripts = {
  "update the notes": {
    steps: [
      {
        tool: "edit",
        args: {
          path: "notes.md",
          expectedRevision: revision(NOTES),
          replacement: "# Notes\n\nsecond draft\n",
        },
      },
    ],
    final: "The notes are updated.",
  },
  "touch the license": {
    steps: [
      {
        tool: "edit",
        args: {
          path: "LICENSE",
          expectedRevision: revision(LICENSE),
          replacement: "Licensed to me\n",
        },
      },
    ],
    final: "I could not change the license.",
  },
};

/** A hook the user wrote and granted: the grant is the digest `/hooks` shows (event, matcher, command). */
const hook = (id, event, script, matcher = [], args = []) => {
  const command = [process.execPath, "-e", script, ...args];
  const grant = createHash("sha256")
    .update(JSON.stringify([event, matcher, command]))
    .digest("hex")
    .slice(0, 12);
  return { id, event, command, ...(matcher.length > 0 ? { matcher } : {}), grant };
};

/** The newest /hooks panel's text, one node per line. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "shell-hooks",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function shellHooks({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "shell-hooks");
  writeFileSync(join(run.workspace, "notes.md"), NOTES);
  writeFileSync(join(run.workspace, "LICENSE"), LICENSE);
  const marker = join(run.workspace, "turn-ended.txt");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-shell-hooks",
        packageId: "shell-hooks",
        value: {
          hooks: [
            hook("branch", "prompt", "console.log('CURRENT-BRANCH=feature-x')"),
            hook(
              "keep-license",
              "pre-tool",
              "console.error('LICENSE is frozen'); process.exit(2)",
              ["LICENSE"],
            ),
            hook(
              "format-check",
              "post-tool",
              "console.log('format: 2 issues in', process.argv[1]); process.exit(1)",
              ["edit", "write"],
              ["{path}"],
            ),
            hook(
              "turn-mark",
              "turn-end",
              `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'done')`,
            ),
            { id: "pending-review", event: "post-tool", command: ["make", "lint"] },
          ],
        },
      },
    ],
    guard,
  );
  await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
  await sleep(1500);
  const shot = (name) =>
    log(capture(run, join(out, name), { settle: 3, rows: 50, cellsOnly: true }));

  const stop = autoApprove(client);
  // The edit goes through; the post-tool hook runs after it and the turn-end hook when the turn settles.
  await sendMessage(client, "please update the notes");
  await until("the turn-end hook's run", async () => existsSync(marker));
  await pluginCommand(client, "hooks", "");
  check(
    "the panel shows the post-tool hook's run and the hook waiting for a grant",
    (await panel(client)).includes("format-check · post-tool edit, write") &&
      (await panel(client)).includes("not granted"),
  );
  check(
    "the edit went through",
    readFileSync(join(run.workspace, "notes.md"), "utf8").includes("second draft"),
  );
  shot("shell-hooks-1-after-edit.png");

  // The guard refuses the call to the protected file; the file stays as it was.
  await sendMessage(client, "please touch the license");
  stop();
  check(
    "the guarded file is unchanged",
    readFileSync(join(run.workspace, "LICENSE"), "utf8") === LICENSE,
  );
  await pluginCommand(client, "hooks", "");
  check("the panel shows the guard's denial", (await panel(client)).includes("denied"));
  shot("shell-hooks-2-guard.png");
}
