// screenshot end to end with fake capture programs (shell scripts found through the `path` setting, so
// no real screen is touched): the model captures the screen (the approval asks every call; the result
// names the saved file and says the model cannot see it), `/shot region` saves into the plugin's data
// folder and shows the picture with Attach / Copy path / Discard, a cancelled picker saves nothing and
// says so, the panel's Screen button captures again, Discard deletes the file, and with no capture tool
// the model's call comes back refused with what to install and where capture happens.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const frame = Buffer.alloc(4);
  frame.writeUInt32BE(data.length);
  const check32 = Buffer.alloc(4);
  check32.writeUInt32BE(crc32(body));
  return Buffer.concat([frame, body, check32]);
};
/** A 320x200 RGB gradient, big enough to recognise in a capture. */
function picture() {
  const [width, height] = [320, 200];
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      rows.set([(x * 255) / width, (y * 255) / height, 160], y * (1 + width * 3) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const FAKE = (dir) => `#!/bin/sh
echo "$@" >> '${dir}/calls.log'
if [ -e '${dir}/cancel' ]; then exit 0; fi
for a in "$@"; do last="$a"; done
/bin/cp '${dir}/picture.png' "$last"
`;

export const scripts = {
  "capture the screen": {
    steps: [{ tool: "screenshot.capture", args: { mode: "screen" } }],
    final: "That is the capture.",
  },
  "capture again": {
    steps: [{ tool: "screenshot.capture", args: { mode: "screen" } }],
    final: "Tried again.",
  },
};

/** The newest /shot panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "screenshot",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function screenshot({ run, out, model, log }) {
  const fake = join(run.workspace, "fake");
  const empty = join(run.workspace, "empty");
  mkdirSync(fake, { recursive: true });
  mkdirSync(empty, { recursive: true });
  writeFileSync(join(fake, "picture.png"), picture());
  writeFileSync(join(fake, "screencapture"), FAKE(fake));
  chmodSync(join(fake, "screencapture"), 0o755);
  const data = join(run.state, "data", "screenshot");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "screenshot");
  const { peer, profileId } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-screenshot", packageId: "screenshot", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  await configure({ path: [fake], systemPath: false, backend: "screencapture" });
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 50,
        cellsOnly: true,
        timeout: 12,
        ...options,
      }),
    );
  const files = () =>
    existsSync(data) ? readdirSync(data).filter((n) => n.startsWith("shot-")) : [];

  const asked = [];
  peer.onPluginApproval((approval) => asked.push(approval.operation));

  await sendMessage(client, "please capture the screen");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "the model's capture saved one picture and named it",
    files().length === 1 && result(/"status":"captured"/u) && result(/"paths":\["[^"]*shot-/u),
  );
  check("the result says the model cannot view the picture", result(/You cannot view it/u));
  check(
    "the approval asked on its own (every call)",
    asked.some((text) => text.includes('"everyCall":true')),
  );
  shot("screenshot-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "shot", "region");
  const shown = await panel(client);
  const name = files().find((n) => shown.includes(n));
  check(
    "/shot region saved a second picture and the panel offers Attach, Copy path and Discard",
    files().length === 2 &&
      name !== undefined &&
      shown.includes(`client:attach:${join(data, name)}`) &&
      shown.includes("client:copy:") &&
      shown.includes(`discard:${name}`) &&
      shown.includes('"kind":"image"'),
  );
  check(
    "the capture program was asked for a region",
    readFileSync(join(fake, "calls.log"), "utf8").includes("-i -s"),
  );
  shot("screenshot-2-panel.png");

  writeFileSync(join(fake, "cancel"), "");
  await pluginCommand(client, "shot", "window");
  await until("the cancelled notice", async () =>
    (await panel(client)).includes("Cancelled, nothing was saved."),
  );
  check("a cancelled picker saves nothing", files().length === 2);
  shot("screenshot-3-cancelled.png");
  rmSync(join(fake, "cancel"));

  await viewAction(
    client,
    await until("the Screen button", () => findAction(client, "screenshot", /^shot:screen$/u)),
    { kind: "press" },
  );
  await until("a third picture", () => files().length === 3);
  const newest = files().toSorted().at(-1);
  await viewAction(
    client,
    await until("the Discard button", () =>
      findAction(client, "screenshot", new RegExp(`^discard:${newest}$`, "u")),
    ),
    { kind: "press" },
  );
  await until("the picture to go", () => files().length === 2);
  check(
    "Discard deleted the file and the panel says so",
    (await panel(client)).includes("Discarded."),
  );

  await configure({ path: [empty], systemPath: false, backend: "screencapture" });
  await sendMessage(client, "please capture again");
  const after = (await transcript(client)).filter((entry) => entry.kind === "tool").at(-1);
  check(
    "with no capture tool the call is refused and says what to do and where capture happens",
    /"status":"refused"/u.test(after?.content ?? "") &&
      /not found/u.test(after?.content ?? "") &&
      /remote host/u.test(after?.content ?? ""),
  );
  check("nothing was saved by the refused call", files().length === 2);
}
