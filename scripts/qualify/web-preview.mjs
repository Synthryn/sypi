// web-preview end to end: the model's preview.screenshot call starts the project's dev server (the
// package.json dev script, run by the plugin as a host job) and takes a real headless-browser picture at a
// phone width; /preview shows the server's address, log and a button per viewport, /preview shots takes
// every viewport (the viewports setting changes what is taken), a typed page is opened, and Stop ends the
// server. Pictures need an installed Chromium-family browser; without one the checks explain that instead.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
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

const CHROME = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((path) => existsSync(path));

const SERVER = `
import http from "node:http";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const page = (title) => "<!doctype html><meta name=viewport content='width=device-width'><body style='font:24px sans-serif;background:#123;color:#fff'><h1>" + title + "</h1><p>Hello from the dev server</p>";
http.createServer((req, res) => {
  console.log(req.method + " " + req.url);
  res.setHeader("content-type", "text/html");
  res.end(page(req.url === "/" ? "Home" : req.url));
}).listen(port, () => console.log("  Local:   http://localhost:" + port + "/"));
`;

export const scripts = {
  "screenshot the phone page": {
    steps: [{ tool: "preview.screenshot", args: { width: 390, path: "/pricing" } }],
    final: "Took the picture.",
  },
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/** Width and height of a PNG. */
const dimensions = (file) => {
  const bytes = readFileSync(file);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

/** The newest /preview panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "preview",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

const reachable = (port, path = "/") =>
  fetch(`http://localhost:${port}${path}`).then(
    (response) => response.ok,
    () => false,
  );

export async function webPreview({ run, out, model, log }) {
  const port = await freePort();
  writeFileSync(join(run.workspace, "server.mjs"), SERVER);
  writeFileSync(
    join(run.workspace, "package.json"),
    JSON.stringify({ name: "demo", scripts: { dev: `node server.mjs --port ${port}` } }),
  );
  const shots = join(run.state, "data", "web-preview", "shots");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "web-preview");
  const { peer, profileId } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-web-preview", packageId: "web-preview", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  await configure({
    toolStartsServer: true,
    settleSeconds: 1,
    ...(CHROME ? { engine: CHROME } : {}),
  });
  const shot = (name, options = {}) =>
    log(capture(run, join(out, name), { settle: 4, rows: 70, cols: 130, timeout: 20, ...options }));
  const stop = autoApprove(client);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));
  const taken = () => (existsSync(shots) ? readdirSync(shots).toSorted() : []);

  await sendMessage(client, "please screenshot the phone page");
  const first = (await results())[0] ?? "";
  check(
    "the tool started the dev server from package.json and it answers",
    first.includes(`http://localhost:${port}`) && (await reachable(port)),
  );
  if (CHROME) {
    check(
      "a phone-width picture was taken",
      /"status":\s*"captured"/u.test(first) &&
        /"width":\s*390/u.test(first) &&
        taken().length === 1,
    );
    check(
      "it is a 390x844 PNG in the plugin's data folder",
      taken().length === 1 && dimensions(join(shots, taken()[0])).join("x") === "390x844",
    );
  } else
    check(
      "without a browser the tool explains what to install",
      first.includes("No browser to take pictures with"),
    );
  shot("web-preview-1-transcript.png");

  await pluginCommand(client, "preview", "");
  const opened = await panel(client);
  check(
    "/preview shows the running server, its log and a button per viewport",
    opened.includes('"Running"') &&
      opened.includes(`http://localhost:${port}`) &&
      opened.includes("GET /pricing") &&
      opened.includes("mobile 390x844") &&
      opened.includes("desktop 1280x800"),
  );
  check(
    "with a picture taken the panel offers to attach it",
    !CHROME || opened.includes("client:attach:"),
  );
  shot("web-preview-2-panel.png", { rows: 60 });

  if (CHROME) {
    await configure({
      viewports: [{ name: "wide", width: 1000, height: 600 }],
      defaultViewport: "wide",
      settleSeconds: 1,
      engine: CHROME,
    });
    await pluginCommand(client, "preview", "shots /about");
    const wide = await panel(client);
    check(
      "the viewports setting decides the buttons and the picture taken",
      wide.includes("wide 1000x600") && !wide.includes("mobile 390x844"),
    );
    const newest = taken().at(-1);
    check(
      "the page typed after shots was opened, at 1000x600",
      newest !== undefined &&
        newest.includes("wide") &&
        dimensions(join(shots, newest)).join("x") === "1000x600" &&
        wide.includes('"kind":"image"') &&
        wide.includes("/about"),
    );
    shot("web-preview-3-wide.png", { rows: 60 });
  }

  await viewAction(
    client,
    await until("the Stop button", () => findAction(client, "preview", /^stop$/u)),
    {
      kind: "press",
    },
  );
  await until("the server to end", async () => !(await reachable(port)));
  check("Stop ended the dev server", !(await reachable(port)));
  check("the panel says it is stopped", (await panel(client)).includes('"Stopped"'));
  stop();
}
