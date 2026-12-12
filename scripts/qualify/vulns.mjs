// Vulnerability lookups (dep-updates) end to end: a workspace with a package-lock.json, the guided "Connect an
// HTTP API" form typed twice (the OSV mirror and the CISA feed, no token), `osvUrl`/`kevUrl`/`kev` as package
// settings pointing at a fake server, the model's `vulns_check` (table card), `/vulns` (chips, advisories,
// fixed versions, Open advisory, the exploited mark), a severity choice, at 150x44 and 45x60, dark and Paper.
import { readFileSync, writeFileSync } from "node:fs";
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

export const scripts = {
  "check the vulnerabilities": { tool: "vulns_check", args: {} },
};

const LOCK = {
  lockfileVersion: 3,
  packages: {
    "": { name: "app", version: "1.0.0" },
    "node_modules/lodash": { version: "4.17.20" },
    "node_modules/minimist": { version: "1.2.0" },
    "node_modules/clean": { version: "1.0.0" },
    "node_modules/a/node_modules/@s/pkg": { version: "2.0.0" },
  },
};
const SHOTS = { "150x44": { cols: 150, rows: 44 }, "45x60": { cols: 45, rows: 60 } };

/** Keys that fill the guided form: address, name, no token. */
const connectForm = (url, name) => [
  "\x10",
  "Connect an HTTP API",
  "\r",
  url,
  "\t",
  name,
  "\t",
  "\t",
  "\t",
  "\r",
];

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export async function vulns({ run, out, model, log }) {
  const port = await freePort();
  const requests = join(out, "osv-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-osv.mjs",
    { QUALIFY_OSV_PORT: String(port), QUALIFY_OSV_LOG: requests },
    "fake osv up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  const shot = (name, options) =>
    log(capture(run, join(out, name), { settle: 2.5, cellsOnly: true, timeout: 40, ...options }));
  try {
    writeFileSync(join(run.workspace, "package-lock.json"), JSON.stringify(LOCK));
    const client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "dep-updates");
    const { peer, profileId } = client;
    await peer.openProfileEditor(profileId);
    await peer.setPluginSettings(
      profileId,
      [
        {
          origin: "local:sypi-dep-updates",
          packageId: "dep-updates",
          value: {
            osvUrl: `http://127.0.0.1:${port}/v1/`,
            kevUrl: `http://127.0.0.1:${port}/feeds/known_exploited_vulnerabilities.json`,
            kev: true,
          },
        },
      ],
      peer.getProfileEditorState(profileId)?.guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    // No token: the destinations are uncredentialed, so the host returns response bodies.
    shot("vulns-1-connect-osv.png", {
      keys: connectForm(`http://127.0.0.1:${port}/v1/`, "osv"),
      cellsOnly: false,
      settle: 2.5,
      timeout: 90,
    });
    shot("vulns-2-connect-kev.png", {
      keys: connectForm(`http://127.0.0.1:${port}/feeds/`, "kev"),
      cellsOnly: false,
      settle: 2.5,
      timeout: 90,
    });
    await sendMessage(client, "please check the vulnerabilities");
    shot("vulns-3-transcript.png", { rows: 60 });
    await pluginCommand(client, "vulns");
    await sleep(2500);
    for (const [size, box] of Object.entries(SHOTS)) shot(`vulns-4-panel-${size}.png`, box);
    await viewAction(
      client,
      await until("the severity choice", () => findAction(client, "deps", /^minsev$/u)),
      { kind: "choice", optionId: "high" },
    );
    await sleep(1500);
    shot("vulns-5-high.png", SHOTS["45x60"]);
    await viewAction(
      client,
      await until("an Open advisory button", () =>
        findAction(client, "deps", /^open:.*\|GHSA-lodash$/u),
      ),
      { kind: "press" },
    );
    await sleep(1500);
    shot("vulns-6-opened.png", SHOTS["150x44"]);
    const settings = join(run.home, "config", "settings.toml");
    writeFileSync(settings, `${readFileSync(settings, "utf8")}[theme]\nid = "paper"\n`);
    await pluginCommand(client, "vulns");
    await sleep(2500);
    for (const [size, box] of Object.entries(SHOTS)) shot(`vulns-7-paper-${size}.png`, box);
    const served = readFileSync(requests, "utf8");
    log(`fake server log:\n${served}`);
    check(
      "OSV was asked once per page by POST querybatch, then one GET per advisory",
      served.split("POST /v1/querybatch").length === 3 &&
        served.includes("GET /v1/vulns/GHSA-lodash") &&
        served.includes('"page_token":"p2"'),
    );
    check(
      "the known-exploited feed was read because kev is on",
      served.includes("GET /feeds/known_exploited_vulnerabilities.json"),
    );
    check(
      "the model's vulns_check returned the advisories with severity and fixed versions",
      (await transcript(client)).some(
        (entry) =>
          entry.kind === "tool" &&
          /GHSA-min2 CVE-2021-44906/u.test(entry.content) &&
          /critical 9\.8/u.test(entry.content) &&
          /4\.17\.21/u.test(entry.content),
      ),
    );
  } finally {
    await fake.stop();
  }
}
