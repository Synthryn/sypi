// licenses end to end over installed fixture dependencies: npm packages (MIT, GPL, an unrecognized license, a
// LICENSE-file-only package), a Cargo.lock with a crate in a fake cargo home, and a go.sum with a module in a
// fake module cache. The model reads `licenses.report` (offenders only, then the GPL family); `/licenses`
// shows the counts, the license table and the filters; a pressed row shows its detail and the ask button; the
// Notices and CSV buttons write files through approved diffs; a deny setting turns warnings into denials.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  autoApprove,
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

const MIT = `MIT License\n\nCopyright (c) 2020 Alice Example\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software, to deal in the Software without restriction. The above copyright notice and this permission notice shall be included in all copies.\n`;
const GPL = "GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n";
const BSD = `Copyright (c) 2015, Bob Example\n\nRedistribution and use in source and binary forms, with or without modification, are permitted. Neither the name of the holder nor the names of its contributors may be used to endorse products derived from this software.\n`;
const npm = (name, version, license, text) => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({
    name,
    version,
    ...(license ? { license } : {}),
  }),
  ...(text ? { [`node_modules/${name}/LICENSE`]: text } : {}),
});
const FILES = {
  "package.json": JSON.stringify({
    name: "shop",
    dependencies: { express: "4", "left-pad": "1", "gpl-widget": "1" },
  }),
  ...npm("express", "4.18.2", "MIT", MIT),
  ...npm("left-pad", "1.3.0", "", BSD),
  ...npm("gpl-widget", "2.0.0", "GPL-3.0", GPL),
  ...npm("mystery", "0.0.1", "Mystery Public Terms 7"),
  "Cargo.lock": `version = 3\n\n[[package]]\nname = "shop"\nversion = "0.1.0"\n\n[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`,
  "cargo-home/registry/src/index/serde-1.0.0/Cargo.toml": `[package]\nname = "serde"\nversion = "1.0.0"\nlicense = "MIT OR Apache-2.0"\n`,
  "go.sum": "github.com/pkg/errors v0.9.1 h1:abc=\n",
  "gomod/github.com/pkg/errors@v0.9.1/LICENSE": BSD,
};

export const scripts = {
  "report the license offenders": {
    steps: [{ tool: "licenses.report", args: { status: "offenders" } }],
    final: "Those are the packages to look at.",
  },
  "report the GPL licenses": {
    steps: [{ tool: "licenses.report", args: { license: "GPL-3.0-only" } }],
    final: "That is the GPL package.",
  },
};

/** The newest /licenses panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "licenses",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function licenses({ run, out, model, log }) {
  const workspace = run.workspace;
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    writeFileSync(join(workspace, path), text);
  }
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "licenses");
  const { peer, profileId } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-licenses", packageId: "licenses", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  const caches = { cargoHome: join(workspace, "cargo-home"), goModCache: join(workspace, "gomod") };
  await configure(caches);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 50,
        cellsOnly: true,
        timeout: 20,
        ...options,
      }),
    );
  const stop = autoApprove(client);

  for (const prompt of ["report the license offenders", "report the GPL licenses"])
    await sendMessage(client, `please ${prompt}`);
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "the report flagged the GPL package as copyleft and the unrecognized license as unknown",
    result(/"copyleft","gpl-widget","2\.0\.0","npm","GPL-3\.0-only"/u) &&
      result(/"unknown","mystery","0\.0\.1","npm","Mystery Public Terms 7"/u),
  );
  check(
    "the license read from a LICENSE file's text and the Go module count as fine",
    result(/\["BSD-3-Clause","2","ok"\]/u),
  );
  check(
    "the GPL search listed only the GPL package",
    result(/"rows":\[\["copyleft","gpl-widget"[^\]]*\]\]/u),
  );
  shot("licenses-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "licenses", "");
  let text = await panel(client);
  check(
    "/licenses shows the counts, the license table and the offenders",
    text.includes("6 packages") &&
      text.includes("1 copyleft") &&
      text.includes("1 unknown") &&
      text.includes('"kind":"table"') &&
      text.includes("gpl-widget"),
  );
  shot("licenses-2-panel.png");

  await viewAction(
    client,
    await until("the all filter", () => findAction(client, "licenses", /^status:all$/u)),
    { kind: "press" },
  );
  await until("every package", async () => (await panel(client)).includes("express"));
  await viewAction(
    client,
    await until("the pick button", () => findAction(client, "licenses", /^pick:1$/u)),
    { kind: "press" },
  );
  await until("the detail", async () => (await panel(client)).includes("client:insert:Replace"));
  check(
    "a pressed row shows its detail and the ask button carries the question",
    (await panel(client)).includes("Open license file") &&
      (await panel(client)).includes("Replace gpl-widget@2.0.0 (GPL-3.0-only)"),
  );
  shot("licenses-3-detail.png");

  await viewAction(
    client,
    await until("the notices button", () => findAction(client, "licenses", /^export:notices$/u)),
    { kind: "press" },
  );
  await until("the notices file", () =>
    existsSync(join(workspace, "THIRD_PARTY_NOTICES.md")) ? true : undefined,
  );
  const notices = readFileSync(join(workspace, "THIRD_PARTY_NOTICES.md"), "utf8");
  check(
    "Notices wrote the grouped file through an approved diff, copyright lines included",
    notices.includes("## MIT") &&
      notices.includes("- express 4.18.2 — Copyright (c) 2020 Alice Example") &&
      notices.includes("## GPL-3.0-only") &&
      !notices.includes("<<licenses:more>>"),
  );
  await viewAction(
    client,
    await until("the CSV button", () => findAction(client, "licenses", /^export:csv$/u)),
    { kind: "press" },
  );
  await until("the CSV file", () =>
    existsSync(join(workspace, "licenses.csv")) ? true : undefined,
  );
  check(
    "CSV wrote one row per package with its verdict",
    readFileSync(join(workspace, "licenses.csv"), "utf8").includes(
      "gpl-widget,2.0.0,npm,GPL-3.0-only,GPL-3.0,copyleft,true,GPL-3.0-only is copyleft",
    ),
  );
  shot("licenses-4-exported.png");

  await configure({ ...caches, copyleftAction: "deny", unknownAction: "deny" });
  await pluginCommand(client, "licenses", "");
  text = await panel(client);
  check(
    "a deny policy turns the warnings into denials",
    text.includes("2 denied") && !text.includes("1 copyleft"),
  );
  shot("licenses-5-denied.png");
  stop();
}
