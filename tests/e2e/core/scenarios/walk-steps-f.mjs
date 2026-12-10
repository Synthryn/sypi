// WALKTHROUGH half 2 sections 24.1 (web fetch and search with a configured destination), 24.8 (/init saves on
// approval), 28 (/schedule, /heartbeat now) and 30.4 (click targets at phone width), done with keys and mouse.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { answeredAfter, toolRequests } from "./daily-kit.js";
import { command, ready, send } from "./kit.js";
import { pluginsTab, scrollTo } from "./plugin-walk.mjs";

const BAD =
  /undefined|NaN|\[object Object\]|TypeError|ENOENT|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/u;

// One loopback site: a page, and a SearXNG-style JSON search (the scripts are fixed before a scenario runs, so the port is too).
const site = createServer((request, response) => {
  if (request.url?.startsWith("/search")) {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        results: [
          {
            title: "Lantern handbook",
            url: "https://lantern.example/handbook",
            content: "How to trim a wick.",
          },
        ],
      }),
    );
    return;
  }
  response.setHeader("content-type", "text/html");
  response.end(
    "<html><head><title>Lantern</title></head><body><h1>Lantern Notes</h1><p>Trim the wick before dusk.</p></body></html>",
  );
}).unref();
await new Promise((done) => site.listen(0, "127.0.0.1", done));
const ORIGIN = `http://127.0.0.1:${String(site.address().port)}/`;

/** The package settings of a person who added `ORIGIN` as a GET destination and named it for fetch and search. */
async function fetchSettings(_root, { peer }, listOnly = false) {
  const list = await peer.setNetworkDestination({
    id: "web-pages",
    url: ORIGIN,
    method: "GET",
    urlPrefix: true,
    allowPrivateAddresses: true,
    loopbackDevelopment: true,
    credentialReference: null,
  });
  const named = {
    destinationId: "web-pages",
    destinationRevision: list.find((entry) => entry.id === "web-pages").revision,
  };
  if (listOnly) return { "search-fetch": { destinations: [named] } };
  return {
    "search-fetch": {
      fetch: named,
      search: { engines: { searxng: { ...named, endpoint: `${ORIGIN}search` } } },
    },
  };
}

/** Asks for a tool call, allows each approval card once, returns the screen once the answer arrived with its card open. */
/** `shows`: what the opened card must hold, matched with whitespace removed (a narrow screen wraps long lines). */
async function askTool(t, app, key, done, shows) {
  const before = toolRequests(t) + 1;
  const answered = (text) => answeredAfter(text, key, done) && toolRequests(t) > before;
  await send(app, key);
  for (;;) {
    await app.waitFor(
      (screen) =>
        answered(screen.text.join("\n")) || screen.text.some((row) => row.includes("Allow once")),
      { timeoutMs: 40000 },
    );
    if (answered((await app.screen()).text.join("\n"))) break;
    // The answer goes to the runtime; until it lands the dock still shows the button, so a click may find it gone.
    await app.clickIdIfShown("approval-once");
    await app.expectStable(undefined, { ms: 300 });
  }
  await app.expectStable(undefined, { ms: 600 });
  const card = { pattern: /▸ .*[✓⚠✗]/u, last: true };
  if ((await app.find(card.pattern)).length > 0) {
    // Pointing at the newest message shows its action bar and moves the cards: settle, then click where the card is now.
    await app.hover(card);
    await app.expectStable(undefined, { ms: 600 });
    await app.click(card);
    // A quiet screen is no proof: the card opens with an animation, and under load its last frame can trail
    // a stretch of quiet longer than any settle window.
    await app.waitFor((screen) => shows.test(screen.text.join("").replace(/\s+/gu, "")), {
      timeoutMs: 8000,
    });
    await app.expectStable(undefined, { ms: 300 });
  }
  return (await app.screen()).text.join("\n");
}

const calls = (...prompts) =>
  Object.fromEntries(
    prompts.map(([key, tool, args, final]) => [key, { steps: [{ tool, args }], final }]),
  );

const SIZES = [
  [150, 44],
  [45, 60],
];

const configured = {
  id: "walk.web-fetch-search",
  area: "walk",
  title:
    "24.1 web.fetch reads a page and web.search lists results once a destination is configured, at 150x44 and 45x60",
  timeoutMs: 120000,
  fixture: {
    plugins: ["search-fetch"],
    calm: true,
    pluginSettings: fetchSettings,
    scripts: calls(
      ["call fetch", "web.fetch", { url: ORIGIN }, "Fetched."],
      ["call search", "web.search", { query: "lantern" }, "Searched."],
    ),
  },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    for (const [cols, rows] of SIZES) {
      await t.step(`${String(cols)}x${String(rows)}`, async () => {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        const fetched = await askTool(t, app, "call fetch", "Fetched.", /Trimthewick/u);
        expect(
          /Lantern Notes/u.test(fetched) && /Trim the wick/u.test(fetched),
          `web.fetch card lacks the page as Markdown:\n${fetched}`,
        );
        expect(!/not configured/iu.test(fetched), `fetch says it is unconfigured:\n${fetched}`);
        expect(!BAD.test(fetched), `web.fetch card shows ${String(BAD.exec(fetched))}`);
        const searched = await askTool(
          t,
          app,
          "call search",
          "Searched.",
          /lantern\.example\/handbook/u,
        );
        const squashed = searched.replace(/\s+/gu, ""); // a narrow screen wraps a long URL
        expect(
          /Lanternhandbook/u.test(squashed) && /lantern\.example\/handbook/u.test(squashed),
          `web.search card lacks the result:\n${searched}`,
        );
        expect(!BAD.test(searched), `web.search card shows ${String(BAD.exec(searched))}`);
        await command(app, "/new");
        await app.expectStable(undefined, { ms: 800 });
      });
    }
  },
};

/** The destination is connected but not yet named: the Settings form names it and web.fetch then works. */
const form = {
  id: "walk.web-fetch-form",
  area: "walk",
  title:
    "24.1 Settings > Plugins > Web search and fetch settings: naming the fetch destination makes web.fetch work, at 150x44 and 45x60",
  timeoutMs: 150000,
  fixture: {
    plugins: ["search-fetch"],
    calm: true,
    pluginSettings: (root, client) => fetchSettings(root, client, true),
    scripts: calls(["call fetch", "web.fetch", { url: ORIGIN }, "Fetched."]),
  },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    for (const [cols, rows] of SIZES) {
      await t.step(`${String(cols)}x${String(rows)}`, async () => {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await pluginsTab(app, cols);
        await scrollTo(app, "Web search and fetch settings");
        if (cols === 150) {
          await scrollTo(app, /❯ Fetch destination/u);
          await app.click(/❯ Fetch destination/u);
          await app.type("web-pages");
          await app.press("Enter");
          await app.expectStable(undefined, { ms: 1500 });
        } else await scrollTo(app, /❯ web-pages/u); // the saved name shows at the narrow size too
        await app.clickId("button-close");
        await app.expectStable(undefined, { ms: 400 });
        const fetched = await askTool(t, app, "call fetch", "Fetched.", /LanternNotes/u);
        expect(/Lantern Notes/u.test(fetched), `web.fetch card lacks the page:\n${fetched}`);
        expect(!BAD.test(fetched), `web.fetch card shows ${String(BAD.exec(fetched))}`);
      });
    }
  },
};

const unconfigured = {
  id: "walk.web-fetch-unconfigured",
  area: "walk",
  title: "24.1 without a destination the web.fetch and web.search cards say nothing is configured",
  timeoutMs: 100000,
  fixture: {
    plugins: ["search-fetch"],
    calm: true,
    scripts: calls(
      ["call fetch", "web.fetch", { url: ORIGIN }, "Fetched."],
      ["call search", "web.search", { query: "lantern" }, "Searched."],
    ),
  },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    const fetched = await askTool(t, app, "call fetch", "Fetched.", /destinationnotconfigured/iu);
    expect(/destination not configured/iu.test(fetched), `fetch card:\n${fetched}`);
    const searched = await askTool(t, app, "call search", "Searched.", /enginesnotconfigured/iu);
    expect(/engines not configured/iu.test(searched), `search card:\n${searched}`);
  },
};

const init = {
  id: "walk.init-save",
  area: "walk",
  title:
    "24.8 /init drafts the instructions file as a diff and writes it only after Save and approval",
  timeoutMs: 100000,
  fixture: { plugins: ["init"], calm: true },
  async run(t) {
    const file = join(t.fixture.workspace, "AGENTS.md");
    writeFileSync(
      join(t.fixture.workspace, "package.json"),
      JSON.stringify({ name: "lantern", scripts: { test: "vitest run", lint: "oxlint" } }),
    );
    const app = await ready(t, { cols: 150, rows: 44 });
    await command(app, "/init");
    await app.waitFor("Save", { timeoutMs: 40000 });
    await app.expectStable(undefined, { ms: 800 });
    expect(!existsSync(file), "AGENTS.md was written before the draft was approved");
    await app.scroll("New file AGENTS.md", "down", 12); // the buttons sit under the diff
    await app.waitFor("Cancel", { timeoutMs: 8000 });
    await app.expectStable(undefined, { ms: 400 });
    await app.tap({ text: "Save", last: true });
    await app.waitFor("Allow once", { timeoutMs: 20000 });
    await app.waitFor(/init: \S+AGENTS\.md\s+\+14 -0/u, { timeoutMs: 8000 }); // the approval shows the file's diff
    expect(!existsSync(file), "AGENTS.md was written before the approval card was answered");
    await app.click("Allow once");
    await app.waitFor("Saved AGENTS.md (14 lines)", { timeoutMs: 20000 });
    const text = readFileSync(file, "utf8");
    expect(
      /npm run test/u.test(text) && /npm run lint/u.test(text),
      `AGENTS.md lacks the commands:\n${text}`,
    );
  },
};

const schedule = {
  id: "walk.schedule-add",
  area: "walk",
  title:
    "28.1 /schedule in 20m remind me adds a reminder with its next time; pause, resume and Run now work",
  timeoutMs: 100000,
  fixture: { plugins: ["scheduler"], calm: true },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    await command(app, "/schedule in 20m remind me to check the build");
    await app.waitFor(/Remind: check the build/u, { timeoutMs: 20000 });
    await app.waitFor(/Next: (today|tomorrow) \d\d:\d\d · in 20 min/u, { timeoutMs: 5000 });
    await app.expectStable(undefined, { ms: 800 });
    await app.tap("Pause");
    await app.waitFor("Next: paused", { timeoutMs: 8000 });
    await app.tap("Resume");
    await app.waitFor(/Next: (today|tomorrow) \d\d:\d\d · in 20 min/u, { timeoutMs: 8000 });
    await app.tap("Run now"); // a view cannot start a turn: it puts the command in the message box
    await app.waitFor("/schedule fire 1", { timeoutMs: 8000 });
  },
};

const heartbeat = {
  id: "walk.heartbeat-now",
  area: "walk",
  title: "28.2 /heartbeat now runs one check-in against the checklist and records what it found",
  timeoutMs: 100000,
  fixture: { plugins: ["heartbeat"], calm: true },
  async run(t) {
    writeFileSync(join(t.fixture.workspace, "HEARTBEAT.md"), "- is the staging site up?\n");
    const app = await ready(t, { cols: 150, rows: 44 });
    await command(app, "/heartbeat now");
    await app.waitFor(/Last: Needs attention today \d\d:\d\d \(run now\): Fake model reply\./u, {
      timeoutMs: 40000,
    });
    await app.waitFor("History (1)", { timeoutMs: 5000 });
    expect((await app.find("▶ Start")).length > 0, "a check-in run by hand started the schedule");
    expect(
      (await app.find("▲ Heartbeat: Fake model reply.")).length > 0,
      "the finding was not raised as a notification",
    );
  },
};

const phone = {
  id: "walk.phone-taps",
  area: "walk",
  title:
    "30.4 at 45x60 a tap on the composer, Send, the header gear and a modal's close reaches its target",
  timeoutMs: 100000,
  async run(t) {
    const size = { cols: 45, rows: 60 };
    const app = await ready(t, size);
    await app.tap("Message SyPi");
    await app.expectFocused("composer-input");
    await app.type("hello phone");
    await app.waitFor("hello phone");
    await app.tap({ text: "Send", last: true });
    await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
    await app.tap("⚙");
    await app.waitFor("Search settings", { timeoutMs: 20000 });
    await app.tap("›"); // the tab stepper's next button
    await app.waitFor(/Chat\s+2\/18/u, { timeoutMs: 8000 });
    await app.tap("✕");
    await app.waitGone("Search settings", { timeoutMs: 8000 });
  },
};

export default [configured, form, unconfigured, init, schedule, heartbeat, phone];
