// voice end to end with a stand-in speech engine: the model reads text aloud (Markdown stripped, code
// summarized), an approval is announced, /speak and /hush work, and the /voice panel and the result
// card are captured. The engine is a script that logs what it was given; nothing is spoken for real.
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  click,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  ROOT,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const REPLY =
  "## Summary\n\nI fixed **three** bugs in [the parser](https://example.com/p):\n\n- the tokenizer\n- the walker\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\nAll tests pass.";

const NOTE = "Remember the milk.\n";
const revision = `sha256:${createHash("sha256").update(NOTE).digest("hex")}`;

/** What the scripted model does for each prompt. */
export const scripts = {
  "read the summary aloud": { tool: "voice.speak", args: { text: REPLY } },
  "change the note": {
    tool: "edit",
    args: { path: "note.txt", expectedRevision: revision, replacement: "Remember the oat milk.\n" },
  },
};

/** Invokes a command that shows no view (`/speak`, `/hush`), as the client does; returns when it was admitted. */
async function command({ plugins, profileId }, name, text) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const record = snapshot.records.find(
    (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === name,
  );
  const admitted = await plugins.invokePluginCommand({
    attachmentId: "qualify",
    command: { registrationId: record.registrationId, expectedRevision: record.revision },
    profileId,
    expectedConfigRevision: snapshot.configRevision,
    submissionId: `voice-${randomUUID()}`,
    arguments: { text },
  });
  if (admitted.status !== "admitted") throw new Error(JSON.stringify(admitted));
}

/** A stand-in `say`: logs its pid, arguments and stdin, then "speaks" for a second. */
function fakeSay(run) {
  const log = join(run.home, "say.log");
  const path = join(run.home, "say");
  writeFileSync(log, "");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      `if [ "$1" = "-v" ] && [ "$2" = "?" ]; then`,
      `  printf '%s\\n' 'Alex                en_US    # Most people recognize me by my voice.' 'Samantha            en_US    # Hello, my name is Samantha.' 'Daniel              en_GB    # Hello, my name is Daniel.'`,
      "  exit 0",
      "fi",
      `echo "PID $$" >> '${log}'`,
      `echo "ARGS $*" >> '${log}'`,
      `printf 'STDIN ' >> '${log}'; cat >> '${log}'; echo >> '${log}'`,
      "exec sleep 1",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return { path, lines: () => readFileSync(log, "utf8").split("\n").filter(Boolean) };
}

export async function voice({ run, out, model, log }) {
  const say = fakeSay(run);
  writeFileSync(join(run.workspace, "note.txt"), NOTE);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  // Package settings go through the profile editor, as the Plugins settings page does.
  await client.peer.openProfileEditor(client.profileId);
  const guard = client.peer.getProfileEditorState(client.profileId)?.guard;
  await client.peer.setPluginSettings(
    client.profileId,
    [
      {
        origin: "local:sypi-voice",
        packageId: "voice",
        value: {
          command: say.path,
          engine: "say",
          voice: "Samantha",
          rate: 200,
          autoApprovals: true,
          interrupt: "queue",
        },
      },
    ],
    guard,
  );
  await client.peer.saveProfileEditor(
    client.profileId,
    client.peer.getProfileEditorState(client.profileId).guard,
  );
  await installPlugin(client, "voice");
  await sleep(1500);

  await sendMessage(client, "read the summary aloud");
  await until("the stripped reply to be spoken", async () =>
    say.lines().some((line) => line.startsWith("STDIN Summary.")),
  );
  const lines = say.lines();
  log(lines.join(" | "));
  check(
    "the reply was spoken with Markdown stripped and the code block summarized",
    lines.includes(
      "STDIN Summary. I fixed three bugs in the parser: the tokenizer. the walker. Code block, 2 lines of ts. All tests pass.",
    ),
  );
  check(
    "the voice and rate settings reached the engine",
    lines.includes("ARGS -r 200 -v Samantha -f -"),
  );
  check(
    "the tool result is a speech card",
    (await transcript(client)).some(
      (entry) => entry.kind === "tool" && /"type":"speech"/u.test(entry.content),
    ),
  );
  const shot = (name, options) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        cellsOnly: true,
        timeout: process.env.HOLD === undefined ? 60 : 1,
        ...options,
      }),
    );
  shot("voice-1-card.png", { rows: 44 });
  shot("voice-2-card-open.png", { rows: 50, keys: [click(30, 12)] });

  // A file approval is announced aloud (the package setting autoApprovals is on).
  const stopApproving = autoApprove(client);
  await sendMessage(client, "change the note please");
  stopApproving();
  await until("the approval announcement", async () =>
    say.lines().includes("STDIN SyPi needs your approval."),
  );

  await command(client, "speak", "Hello from the command.");
  await until("/speak text to reach the engine", async () =>
    say.lines().includes("STDIN Hello from the command."),
  );
  await pluginCommand(client, "voice", "");
  await sleep(1000);
  shot("voice-3-panel.png", { rows: 60 });
  // HOLD=<seconds>: keep everything up and write a launch script, to look at the panel in a real terminal.
  if (process.env.HOLD !== undefined) {
    const exports = Object.entries({
      SYPI_HOME: run.env.SYPI_HOME,
      SYPI_CREDENTIAL_STORE: "file",
      XDG_STATE_HOME: join(run.home, "xdg"),
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    }).map(([key, value]) => `export ${key}=${value}`);
    writeFileSync(
      join(out, "launch.sh"),
      `#!/bin/sh\nunset NO_COLOR CI FORCE_COLOR\ncd ${run.workspace}\n${exports.join("\n")}\nexec ${process.execPath} ${join(ROOT, "scripts/start.mjs")}\n`,
      { mode: 0o755 },
    );
    await sleep(Number(process.env.HOLD) * 1000);
  }
  const stop = await until("the Stop button", () => findAction(client, "voice", /^stop$/u));
  await viewAction(client, stop, { kind: "press" });
  await sleep(800);
  shot("voice-4-stopped.png", { rows: 60 });
  const before = say.lines().length;
  await command(client, "speak", "stop");
  await command(client, "hush", "");
  await sleep(500);
  check("stopping with nothing playing starts nothing", say.lines().length === before);
}
