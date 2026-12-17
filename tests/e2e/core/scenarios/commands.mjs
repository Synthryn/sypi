// Every core slash command and alias does something visible.
import { readFileSync } from "node:fs";
import { expect } from "../lib/expect.mjs";
import { sleep } from "../lib/session.mjs";

const ALIASES_FILE = new URL("../../../../apps/sypi/src/actions/aliases.ts", import.meta.url);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** A slash command as typed or offered: after a space, never inside a path such as the workspace's. */
const typed = (name) => new RegExp(`(?:^|\\s)/${escape(name)}(?=\\s|$)`, "u");

async function ready(t, opts) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  return app;
}

async function slash(app, command) {
  await app.type(command);
  await app.waitFor(command);
  await app.expectStable(undefined, { ms: 300 });
  await app.press("Enter");
}

async function backToComposer(app) {
  await app.press("Esc");
  await app.waitFor("Message SyPi", { timeoutMs: 10000 });
}

async function exitsWithin(app, ms, what) {
  const t0 = Date.now();
  while (!app.exited) {
    expect(Date.now() - t0 < ms, `${what}: the client was still running ${ms} ms later`);
    await sleep(50);
  }
}

/** `{ canonical: [aliases] }` read from the product's alias table, so the scenario cannot drift. */
function aliasTable() {
  const table = {};
  for (const [, name, list] of readFileSync(ALIASES_FILE, "utf8").matchAll(
    /^\s+(\w+): \[([^\]]*)\]/gmu,
  ))
    table[name] = [...list.matchAll(/"([^"]+)"/gu)].map((m) => m[1]);
  return table;
}

export default [
  {
    id: "commands.quit-aliases",
    area: "commands",
    title: "/quit, /exit and /q each leave within 2 s and leave no process behind",
    async run(t) {
      for (const command of ["/quit", "/exit", "/q"]) {
        const app = await ready(t);
        await t.step(`${command} exits`, async () => {
          await slash(app, command);
          await exitsWithin(app, 2000, command);
        });
      }
    },
  },
  {
    id: "commands.alias-resolve",
    area: "commands",
    title:
      "Typing any alias of apps/sypi/src/actions/aliases.ts makes the slash menu offer its command",
    timeoutMs: 240000,
    async run(t) {
      const app = await ready(t);
      const missing = [];
      const absent = [];
      for (const [canonical, aliases] of Object.entries(aliasTable())) {
        // Commands that a package supplies are not core: skip them when the command itself is not offered.
        // A quiet screen is no answer before the typing is drawn: wait for it, and for each clear to land.
        await app.type(`/${canonical}`);
        await app.waitFor(typed(canonical));
        await app.expectStable(undefined, { ms: 250 });
        const offered = (await app.find(new RegExp(`/${escape(canonical)}\\b`, "u"))).length > 1;
        for (let i = 0; i <= canonical.length; i += 1) await app.press("Backspace");
        await app.waitGone(typed(canonical));
        if (!offered) {
          absent.push(canonical);
          continue;
        }
        for (const alias of aliases) {
          await app.type(`/${alias}`);
          await app.waitFor(typed(alias));
          await app.expectStable(undefined, { ms: 250 });
          const row = new RegExp(`/${escape(canonical)}\\b`, "u");
          if ((await app.find(row)).length === 0) missing.push(`/${alias} -> /${canonical}`);
          for (let i = 0; i <= alias.length; i += 1) await app.press("Backspace");
          await app.waitGone(typed(alias));
        }
      }
      if (absent.length > 0)
        t.note(`not core (not offered, skipped): ${absent.map((c) => `/${c}`).join(" ")}`);
      expect(missing.length === 0, `aliases that do not resolve: ${missing.join(", ")}`);
    },
  },
  {
    id: "commands.alias-run",
    area: "commands",
    title: "Aliases run their command: /config /cost /signin /hotkeys /feedback and /clear",
    async run(t) {
      const app = await ready(t);
      await app.type("before clear");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      for (const [alias, shows] of [
        ["/config", "Search settings"],
        ["/cost", "Input tokens"],
        ["/signin", "Search providers"],
        // The slash menu names the command "Hotkeys" too, so wait for the sheet's own search field.
        ["/hotkeys", "Search shortcuts"],
      ]) {
        await t.step(`${alias} opens ${shows}`, async () => {
          await slash(app, alias);
          await app.waitFor(shows);
          await backToComposer(app);
        });
      }
      await t.step(
        "/clear asks, then stops sending the old conversation to the model",
        async () => {
          await slash(app, "/clear");
          await app.waitFor("Clear the context?");
          await app.clickId("session-clear-confirm");
          await app.waitFor("Context cleared");
          const sent = t.fixture.model.log().length;
          await app.type("after clear");
          await app.press("Enter");
          await app.waitFor(() => t.fixture.model.log().slice(sent).includes("after clear"));
          expect(
            !t.fixture.model.log().slice(sent).includes("before clear"),
            "the cleared conversation was still sent to the model",
          );
        },
      );
      await t.step("/feedback opens the bug report", async () => {
        await slash(app, "/feedback");
        await app.waitFor("Bug report");
      });
    },
  },
  {
    id: "commands.unknown",
    area: "commands",
    title: "An unknown /command says so and is never sent to the model",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/nonexistentcmd");
      await t.step("a message names the command as unknown", () =>
        app.waitFor(/unknown command|not a command|no such command|unknown slash/iu, {
          timeoutMs: 5000,
        }),
      );
      await t.step("nothing went to the model", async () => {
        await app.expectStable(undefined, { ms: 600 });
        expect(
          !t.fixture.model.log().includes("nonexistentcmd"),
          "the unknown command was sent to the model as a message",
        );
      });
    },
  },
  {
    id: "commands.args",
    area: "commands",
    title: "Commands with arguments: /theme x, /cd path (Stay and Move), /model name",
    async run(t) {
      const app = await ready(t);
      await t.step("/theme with a bad name explains itself", async () => {
        await slash(app, "/theme nonesuch");
        await app.waitFor("unknown theme: nonesuch");
      });
      await t.step("/cd asks before moving; Stay closes the question", async () => {
        // A fresh session moves without asking (session.cdConfirm = dirty); a message makes it dirty.
        await app.type("hello");
        await app.waitFor("hello");
        await app.press("Enter");
        await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
        // Not an ancestor of the private state directory, which the runtime refuses to move over.
        await slash(app, "/cd /usr");
        await app.waitFor("Move this session?");
        await app.clickId("session-cd-stay");
        await app.waitGone("Move this session?");
        await app.waitFor("Message SyPi");
      });
      await t.step("/model with a name narrows the picker to it", async () => {
        // The first Enter takes the completion, the model's name (llama-3-8b since 1135926a1); the second runs it.
        await slash(app, "/model llama");
        await app.waitFor("/model llama-3-8b");
        await app.expectStable(undefined, { ms: 300 });
        await app.press("Enter");
        await app.waitFor("Choose model");
        await app.waitFor("◇ llama-3-8b");
        await app.waitGone("Sign in to xAI", { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "commands.model-signins",
    area: "commands",
    title:
      "/model offers a few providers to sign in to, says how many more there are, and typing a name finds one",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/model");
      await t.step("only the first providers show, with a count of the rest", async () => {
        await app.waitFor("Not signed in");
        await app.waitFor(/\d+ more providers/u);
        await app.waitGone(/Sign in to CoreWeave/u, { timeoutMs: 3000 });
      });
      await t.step("typing a provider's name lists it", async () => {
        await app.type("coreweave");
        await app.waitFor(/Sign in to CoreWeave/u);
        await app.waitGone(/\d+ more providers/u);
      });
    },
  },
  {
    id: "commands.focus",
    area: "commands",
    title: "/focus hides the status line and header chrome; Alt+Z brings them back",
    async run(t) {
      const app = await ready(t);
      await t.step("status line is shown", () => app.waitFor(/runtime/u));
      await t.step("/focus hides the chrome but keeps the composer", async () => {
        await slash(app, "/focus");
        await app.waitGone(/✓ runtime/u);
        await app.waitFor("Message SyPi");
      });
      await t.step("Alt+Z restores it", async () => {
        await app.press("Alt+Z");
        await app.waitFor(/✓ runtime/u);
      });
    },
  },
  {
    id: "commands.inbox",
    area: "commands",
    title: "/inbox lists notifications; Mark all read clears the unread count; Clear empties it",
    async run(t) {
      const app = await ready(t);
      // No notice exists at startup: /dnd raises a toast, which the center keeps.
      await t.step("a notice arrives", async () => {
        await slash(app, "/dnd");
        await app.waitFor(/Do not disturb|disturb/iu, { timeoutMs: 20000 });
      });
      // A narrow status line has no room for the unread count; the list marks the entry instead.
      const wide = app.size.cols >= 60;
      if (wide) await t.step("the unread count is in the status line", () => app.waitFor(/1 new/u));
      await slash(app, "/inbox");
      await t.step("notification center lists the system notice", async () => {
        await app.waitFor("Notifications");
        await app.waitFor("Search notifications");
        await app.waitFor("System");
        await app.waitFor("●");
      });
      await t.step("Mark all read clears the unread count", async () => {
        await app.clickId("center-mark-read");
        await app.waitGone("●");
        if (wide) await app.waitGone(/1 new/u);
      });
      await t.step("Clear removes the entries", async () => {
        await app.clickId("center-clear");
        await app.waitGone("System");
      });
      await t.step("Esc closes it", () => backToComposer(app));
    },
  },
  {
    id: "commands.jobs",
    area: "commands",
    title: "/jobs and its /bg alias say there are none; /canceljob answers visibly",
    async run(t) {
      for (const command of ["/jobs", "/bg"]) {
        const app = await ready(t);
        await t.step(`${command} reports no background jobs`, async () => {
          await slash(app, command);
          await app.waitFor("No background jobs yet.");
        });
      }
      const app = await ready(t);
      await t.step("/canceljob with nothing to cancel answers", async () => {
        await slash(app, "/canceljob");
        await app.waitFor(/no running job|nothing to cancel/iu, { timeoutMs: 5000 });
        await app.waitFor("Message SyPi", { timeoutMs: 5000 }); // the command text leaves the composer
      });
    },
  },
  {
    id: "commands.agents",
    area: "commands",
    title: "/agents opens the subagent viewer and says there are none yet",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/agents");
      await app.waitFor("No agents yet.");
    },
  },
  {
    id: "commands.mcp",
    area: "commands",
    title: "/mcp lists servers (empty state), Add server opens a form, Esc closes",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/mcp");
      await t.step("empty state and the page title", async () => {
        await app.waitFor("MCP servers");
        await app.waitFor("No MCP servers configured.");
      });
      await t.step("Add server opens a form", async () => {
        await app.clickId("mcp-add");
        await app.waitFor(/Name|Command|URL|Transport/u);
      });
      await t.step("Esc leaves", async () => {
        await app.press("Esc");
        await app.press("Esc");
        await app.waitGone("MCP servers", { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "commands.plugins",
    area: "commands",
    title: "/plugins opens the Plugins page with the installed list and the path field",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/plugins");
      await app.waitFor("Plugin folder path");
      await app.waitFor("No plugins installed.");
      expect(!/\bExtensions?\b/u.test(await app.text()), "the Plugins page still says Extensions");
    },
  },
  {
    id: "commands.extensions",
    area: "commands",
    title:
      "/extensions, the alias of /plugins, lists the installed (none) and the available plugins with Show details",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/extensions");
      await t.step("empty installed list, a path field and the catalog", async () => {
        await app.waitFor("Plugin folder path");
        await app.waitFor("No plugins installed.");
        await app.waitFor("Available");
        await app.waitFor("Show details");
      });
      await t.step("the Show details button opens the extension's details", async () => {
        const before = await app.text();
        await app.clickId("extension-review-goal");
        await app.waitFor(async () => (await app.text()) !== before, { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "commands.login",
    area: "commands",
    title: "/login opens the provider list; typing filters it; Esc closes",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/login");
      await t.step("provider list with signed-in account", async () => {
        await app.waitFor("Search providers");
        await app.waitFor("Signed in");
        await app.waitFor("Anthropic subscription");
      });
      await t.step("typing filters the providers", async () => {
        await app.type("groq");
        await app.waitFor("Groq");
        await app.waitGone("Anthropic subscription");
      });
      await t.step("Esc closes", () => backToComposer(app));
    },
  },
  {
    id: "commands.profile",
    area: "commands",
    title: "/profile opens the profile editor with Use / Save / Discard; Esc closes",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/profile");
      await t.step("editor shows the profile and its actions", async () => {
        await app.waitFor("Instructions");
        await app.waitFor("Model");
        await app.waitFor("Use");
        await app.waitFor("Save");
        await app.waitFor("Discard edits");
      });
      await t.step("Esc closes", () => backToComposer(app));
    },
  },
  {
    id: "commands.settings",
    area: "commands",
    title: "/settings opens Settings with tabs; clicking a tab changes the page; Esc closes",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/settings");
      await t.step("tabs are listed", async () => {
        await app.waitFor("Search settings");
        // A narrow window shows one tab at a time (a pager), so only the open tab is named.
        for (const tab of app.size.cols < 60
          ? ["Appearance"]
          : ["Appearance", "Composer", "Keys", "Models"])
          await app.waitFor(tab);
      });
      await t.step("clicking a tab changes the page", async () => {
        const before = await app.text();
        await app.clickId(app.size.cols < 60 ? "settings-tab-next" : "settings-tab-keys");
        await app.waitFor(async () => (await app.text()) !== before);
      });
      await t.step("Esc closes", () => backToComposer(app));
    },
  },
  {
    id: "commands.usage",
    area: "commands",
    title: "/usage shows token and cost rows, and the counts of a finished turn",
    async run(t) {
      const app = await ready(t);
      await app.type("count me");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      await slash(app, "/usage");
      await t.step("rows are shown", async () => {
        await app.waitFor("Input tokens");
        await app.waitFor("Output tokens");
        await app.waitFor("Cost");
      });
      await t.step("the fake model's reported usage (1200 in / 80 out) is shown", async () => {
        const text = await app.text();
        expect(/Input tokens\s+(1[.,]?2k?|1200)/u.test(text), `no input count:\n${text}`);
        expect(/Output tokens\s+(80\b)/u.test(text), `no output count:\n${text}`);
      });
      await t.step("Esc closes", () => backToComposer(app));
    },
  },
];
