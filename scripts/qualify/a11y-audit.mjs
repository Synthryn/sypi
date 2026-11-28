// a11y-audit end to end: the model audits a page served on loopback (a real headless-browser run of the
// bundled rules: violations by impact with selector and snippet), a clean page (nothing found), a
// workspace html file, and an address that is not loopback (refused until allowRemote is set). /a11y opens
// the panel (impact groups, code snippets, an "Ask the agent to fix" button per rule); the minImpact
// setting and a typed address change what it shows. Needs an installed Chromium-family browser;
// without one the checks explain that instead.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as listener } from "node:net";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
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

const PAGES = join(ROOT, "plugins", "a11y-audit", "test", "pages");
const CHROME = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((path) => existsSync(path));

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = listener();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
// The scripts name the page server's address, so its port is chosen when this module loads.
const PORT = await freePort();

export const scripts = {
  "audit the bad page": { tool: "a11y.audit", args: { url: `http://localhost:${PORT}/bad.html` } },
  "audit the good page": {
    tool: "a11y.audit",
    args: { url: `http://localhost:${PORT}/good.html` },
  },
  "audit the file": { tool: "a11y.audit", args: { path: "pages/bad.html" } },
  "audit the website": { tool: "a11y.audit", args: { url: "https://example.com/" } },
};

/** The newest /a11y panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "a11y",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function a11yAudit({ run, out, model, log }) {
  const server = createServer((req, res) => {
    const file = join(PAGES, (req.url ?? "/").slice(1).replace(/[^a-z0-9.]/gu, ""));
    if (!file.endsWith(".html") || !existsSync(file)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("content-type", "text/html");
    res.end(readFileSync(file));
  });
  await new Promise((done) => server.listen(PORT, "127.0.0.1", done));
  const port = PORT;
  mkdirSync(join(run.workspace, "pages"));
  copyFileSync(join(PAGES, "bad.html"), join(run.workspace, "pages", "bad.html"));
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "a11y-audit");
  const { peer, profileId } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-a11y-audit", packageId: "a11y-audit", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  await configure({ settleSeconds: 0, panelRules: 40, ...(CHROME ? { engine: CHROME } : {}) });
  const shot = (name, options = {}) =>
    log(capture(run, join(out, name), { settle: 4, rows: 70, cols: 130, timeout: 25, ...options }));
  const stop = autoApprove(client);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));

  await sendMessage(client, "please audit the bad page");
  const bad = (await results())[0] ?? "";
  if (CHROME) {
    check(
      "the bad page's violations came back by impact, with selectors and snippets",
      /"status":\s*"audited"/u.test(bad) &&
        bad.includes('"rule":"image-alt"') &&
        bad.includes('"impact":"critical"') &&
        bad.includes('"selector":"#logo"') &&
        bad.includes("<img") &&
        bad.includes('"rule":"color-contrast"'),
    );
    shot("a11y-audit-1-transcript.png");
    await sendMessage(client, "please audit the good page");
    check(
      "the clean page has no violations",
      /"total":\s*0/u.test((await results())[1] ?? "") &&
        (await results())[1].includes("No violations"),
    );
    await sendMessage(client, "please audit the file");
    check(
      "a workspace html file is audited as a file",
      /"status":\s*"audited"/u.test((await results())[2] ?? "") &&
        (await results())[2].includes("pages/bad.html"),
    );
  } else
    check(
      "without a browser the tool explains what to install",
      bad.includes("Install Google Chrome"),
    );
  await sendMessage(client, "please audit the website");
  const remote = (await results()).at(-1) ?? "";
  check(
    "an address that is not loopback is refused",
    /"status":\s*"refused"/u.test(remote) && remote.includes("allowRemote"),
  );

  if (!CHROME) {
    stop();
    server.close();
    return;
  }
  await pluginCommand(client, "a11y", `http://localhost:${port}/bad.html`);
  const opened = await panel(client);
  check(
    "/a11y shows impact groups, the rule, its selector and html, and an ask-the-agent button",
    opened.includes("Critical:") &&
      opened.includes("Serious:") &&
      opened.includes("Minor:") &&
      opened.includes("v:image-alt") &&
      opened.includes("#logo") &&
      opened.includes('"language":"html"') &&
      opened.includes("client:insert:Fix the image-alt accessibility violations"),
  );
  shot("a11y-audit-2-panel.png", { rows: 80 });

  await configure({
    settleSeconds: 0,
    engine: CHROME,
    panelRules: 40,
    minImpact: "serious",
    panelNodes: 1,
  });
  await pluginCommand(client, "a11y", `http://localhost:${port}/bad.html`);
  const serious = await panel(client);
  check(
    "the minImpact setting leaves out moderate and minor groups",
    serious.includes("Critical:") && !serious.includes("Minor:") && !serious.includes("Moderate:"),
  );

  await viewAction(
    client,
    await until("the page box", () => findAction(client, "a11y", /^target$/u)),
    { kind: "input", text: `http://localhost:${port}/good.html` },
  );
  await until("the clean page's panel", async () =>
    (await panel(client)).includes("No violations"),
  );
  check("a typed address is audited and the panel shows the clean page", true);
  shot("a11y-audit-3-clean.png");
  stop();
  server.close();
}
