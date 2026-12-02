// Tier 2: deep scenarios for the daily-coding plugins, headless against a real runtime with the scripted fake model
// (scripts/qualify/fake-model.mjs). They port the assertions of scripts/qualify/{cost-guard,plan,task-runner,code-intel}
// and add git, goal, notifications and web (search-fetch), which had no qualify scenario. No screenshots: what a person
// sees is the core E2E's job; this checks that the plugin does its work through the real host.
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  findAction,
  pluginCommand,
  sendMessage,
  transcript,
  viewAction,
} from "../../../scripts/qualify/lib.mjs";
import { REAL_HOME } from "../core/lib/osenv.mjs";
import { catalogEntries, installEntry, sleep, snapshotOf, startHome, until } from "./lib.mjs";
import { fakeCapture, scratch, sshConfigFixture, seedWorkspace, viewText } from "./smoke.mjs";

/** A scenario's home: runtime + scripted model + the plugin installed, ready for turns and commands. */
async function open(t, { plugin, scripts, args = [], setup, settings }) {
  const home = await startHome({ args, approve: true, scripts });
  t.onDone(() => home.close());
  seedWorkspace(home.run.workspace);
  await setup?.(home.run.workspace);
  const { client } = home;
  if (settings !== undefined) {
    // Package settings go through the profile editor, as the Plugins settings page does.
    const { peer, profileId } = client;
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [
        {
          origin: `local:sypi-${plugin}`,
          packageId: plugin,
          value: typeof settings === "function" ? await settings(client) : settings,
        },
      ],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
  }
  await installEntry(
    client,
    catalogEntries().find((entry) => entry.id === plugin),
  );
  await sleep(1500);
  return {
    home,
    client,
    workspace: home.run.workspace,
    /** One user turn; fails (with the model's last requests) when the turn does not end in time. */
    async say(text, ms = 45000) {
      const ended = await sendMessage(client, text, ms);
      if (ended === undefined)
        t.fail(
          `the turn for "${text}" did not end in ${ms} ms\n${home.model?.log().slice(-1200)}\n${(
            await transcript(client)
          )
            .slice(-3)
            .map((row) => JSON.stringify(row).slice(0, 400))
            .join("\n")}`,
        );
      return ended;
    },
    command: (name, text = "") => pluginCommand(client, name, text),
    /** Tool-result rows of the transcript (their JSON text). */
    async results() {
      return (await transcript(client))
        .filter((row) => row.kind === "tool")
        .map((row) => row.content);
    },
    async rows() {
      return transcript(client);
    },
    /** The newest panel of `viewId` as text. */
    async panel(viewId) {
      const { snapshot } = await snapshotOf(client);
      const views = snapshot.deliveries
        .map(({ delivery }) => delivery)
        .filter((d) => d.kind === "panel" && d.view.scope.viewId === viewId);
      return views.length === 0 ? "" : viewText(views.at(-1).view.root).join(" | ");
    },
    async notices() {
      const { snapshot } = await snapshotOf(client);
      return snapshot.deliveries
        .map(({ delivery }) => delivery)
        .filter((d) => d.kind === "notification")
        .map((d) => `${d.severity}: ${d.text}`);
    },
    press: async (viewId, pattern, value = { kind: "press" }) =>
      viewAction(
        client,
        await until(`the ${pattern} action of ${viewId}`, () =>
          findAction(client, viewId, pattern),
        ),
        value,
      ),
  };
}

const sawIn = (texts, pattern) => texts.some((text) => pattern.test(text));

const gitScenario = {
  id: "deep.git",
  plugin: "git",
  title:
    "git: the model reads status, diff, log, show and blame; /commit lists and stages the change",
  scripts: {
    "show status": { steps: [{ tool: "git.status", args: {} }], final: "Status read." },
    "show diff": { steps: [{ tool: "git.diff", args: { stat: true } }], final: "Diff read." },
    "show log": { steps: [{ tool: "git.log", args: { n: 5 } }], final: "Log read." },
    "show commit": { steps: [{ tool: "git.show", args: { rev: "HEAD" } }], final: "Commit read." },
    "show blame": {
      steps: [{ tool: "git.blame", args: { path: "src/index.ts" } }],
      final: "Blame read.",
    },
  },
  async run(t) {
    const s = await open(t, {
      plugin: "git",
      scripts: gitScenario.scripts,
      setup: (ws) => writeFileSync(join(ws, "src/index.ts"), "export const answer: number = 43;\n"),
    });
    for (const prompt of ["show status", "show diff", "show log", "show commit", "show blame"])
      await t.step(prompt, () => s.say(prompt));
    const results = await s.results();
    t.check(
      sawIn(results, /src\/index\.ts/u),
      `git.status/diff named no changed file:\n${results.join("\n")}`,
    );
    t.check(sawIn(results, /initial/u), "git.log / git.show did not carry the commit subject");
    t.check(sawIn(results, /answer/u), "git.blame / git.diff did not carry the source line");
    await t.step("/commit lists the changed file and offers staging", async () => {
      await s.command("commit");
      const panel = await s.panel("commit");
      t.check(/src\/index\.ts/u.test(panel) && /Stage/u.test(panel), `/commit panel: ${panel}`);
    });
    await t.step("Stage selected stages it (git index changes)", async () => {
      await s.press("commit", /^stage$/u);
      await until(
        "src/index.ts to be staged",
        () =>
          spawnSync("git", ["diff", "--cached", "--name-only"], {
            cwd: s.workspace,
            encoding: "utf8",
          }).stdout.includes("src/index.ts"),
        10000,
      ).catch(() => t.fail("pressing Stage did not stage src/index.ts"));
    });
  },
};

const costGuardScenario = {
  id: "deep.cost-guard",
  plugin: "cost-guard",
  title: "cost-guard: warning and stop notices, a refused turn, /budget, raise, answered again",
  scripts: { question: { steps: [], final: "A short answer." } },
  async run(t) {
    const s = await open(t, {
      plugin: "cost-guard",
      scripts: costGuardScenario.scripts,
      settings: {
        sessionTokenLimit: 2500,
        warnThresholds: [50],
        raiseTokens: 5000,
        prices: [{ model: "fake-model", input: 1000, output: 2000 }],
      },
    });
    await s.say("first question");
    await until("the warning notice", async () =>
      (await s.notices()).some((n) => /^warning: .*51% of the session token limit/u.test(n)),
    ).catch(async () => t.fail(`no 50% warning; notices: ${(await s.notices()).join(" / ")}`));
    await s.say("second question");
    await sleep(1500);
    await until("the stop notice", async () =>
      (await s.notices()).some((n) => /^error: .*session token limit is reached/u.test(n)),
    ).catch(async () => t.fail(`no stop notice; notices: ${(await s.notices()).join(" / ")}`));
    await s.say("third question");
    const rows = (await s.rows()).map((row) => JSON.stringify(row)).join("\n");
    t.check(rows.includes("/budget raise"), "the third turn was not refused with the way out");
    t.check(
      !(await s.rows()).some(
        (row) =>
          JSON.stringify(row).includes("third question") &&
          JSON.stringify(row).includes("A short answer"),
      ),
      "the third turn reached the model",
    );
    await s.command("budget");
    const panel = await s.panel("cost-guard");
    t.check(
      panel.includes("fake-model") && panel.includes("Today") && panel.includes("102%"),
      `/budget: ${panel}`,
    );
    await s.press("cost-guard", /^raise$/u);
    await until("the raise to be noted", async () =>
      (await s.panel("cost-guard")).includes("Raised every limit"),
    );
    await s.say("fourth question");
    const answered = (await s.rows()).filter((row) =>
      JSON.stringify(row).includes("A short answer."),
    ).length;
    t.check(answered >= 3, `after the raise the next turn was not answered (${answered} answers)`);
  },
};

const TOUR = {
  title: "Index tour",
  steps: [{ file: "src/index.ts", line: 1, title: "The answer", note: "A constant." }],
};
const codeTourScenario = {
  id: "deep.code-tour",
  plugin: "code-tour",
  title: "code-tour: code_tour_write asks for the tool and the write, then saves the tour",
  scripts: {
    "write a tour": { steps: [{ tool: "code_tour_write", args: TOUR }], final: "Saved." },
  },
  async run(t) {
    const s = await open(t, { plugin: "code-tour", scripts: codeTourScenario.scripts });
    await s.say("write a tour");
    const asked = [...new Set(s.client.approvals)].join(", ");
    t.check(
      /tool\.invoke code_tour_write/u.test(asked),
      `no tool approval asked (asked: ${asked})`,
    );
    t.check(
      /workspace\.write .*index-tour\.json/u.test(asked),
      `no write approval asked (asked: ${asked})`,
    );
    t.check(
      existsSync(join(s.workspace, ".sypi/tours/index-tour.json")),
      `the tour was not written; results: ${(await s.results()).join("\n").slice(0, 600)}`,
    );
  },
};

const sshHostsScenario = {
  id: "deep.ssh-hosts",
  plugin: "ssh-hosts",
  title: "ssh-hosts: hosts come from the configPath setting, not the real ~/.ssh/config",
  scripts: { "list hosts": { steps: [{ tool: "ssh.hosts", args: {} }], final: "Listed." } },
  async run(t) {
    const dir = scratch(t);
    const s = await open(t, { plugin: "ssh-hosts", scripts: sshHostsScenario.scripts });
    await sshConfigFixture(
      s.client,
      dir,
      "Host fixture-box\n  HostName 192.0.2.7\n  User tester\n  Port 2222\n",
    );
    await s.say("list hosts");
    const [result = ""] = await s.results();
    t.check(/fixture-box/u.test(result), `the fixture host is not listed: ${result.slice(0, 400)}`);
    t.check(!result.includes(REAL_HOME), "the result shows the real home path");
  },
};

const screenshotScenario = {
  id: "deep.screenshot",
  plugin: "screenshot",
  title: "screenshot: capture runs the program named in the settings, never a real screen grab",
  scripts: {
    "take a shot": {
      steps: [{ tool: "screenshot.capture", args: { mode: "screen" } }],
      final: "Done.",
    },
  },
  async run(t) {
    const settings = fakeCapture(scratch(t));
    const s = await open(t, {
      plugin: "screenshot",
      scripts: screenshotScenario.scripts,
      settings,
    });
    await s.say("take a shot");
    const [result = ""] = await s.results();
    // The 1x1 picture can only come from the fake program: no real screen was grabbed.
    t.check(
      /"status":"captured"/u.test(result) && /\(1x1\)/u.test(result),
      `the fake program's picture was not captured: ${result.slice(0, 400)}`,
    );
  },
};

const PLAN = {
  title: "Rework login",
  steps: [
    { text: "Read the session code", files: ["src/session.ts"] },
    { text: "Change the expiry check", files: ["src/session.ts", "src/auth.ts"] },
    { text: "Cover it with tests", files: ["test/session.test.ts"] },
  ],
  risks: ["Existing sessions are signed out", "The refresh token format must not change"],
};
const planScenario = {
  id: "deep.plan",
  plugin: "plan",
  title: "plan: plan mode holds an edit, the plan card is approved, the todo list is seeded",
  scripts: {
    "edit the readme": {
      tool: "edit",
      args: {
        path: "README.md",
        expectedRevision: `sha256:${"0".repeat(64)}`,
        replacement: "changed\n",
        intent: null,
      },
    },
    "plan the login rework": { tool: "submit", args: PLAN },
    "carry on": {
      tool: "todo",
      args: {
        op: "init",
        phases: [{ name: PLAN.title, items: PLAN.steps.map((step) => step.text) }],
        phase: null,
        task: null,
        items: null,
        intent: null,
      },
    },
  },
  async run(t) {
    const s = await open(t, { plugin: "plan", scripts: planScenario.scripts });
    await s.command("plan");
    await s.say("please edit the readme");
    const rows = await s.rows();
    t.check(
      rows.some((row) => row.kind === "assistant" && /Done/u.test(row.content)) &&
        readFileSync(join(s.workspace, "README.md"), "utf8") === "# pe\n",
      "the edit was not held in plan mode (the turn did not end, or README.md changed)",
    );
    await s.say("plan the login rework");
    await until("the plan to wait for a decision", async () =>
      (await s.panel("plan-mode")).includes("Phase: review"),
    ).catch(async () => t.fail(`plan panel never reached review: ${await s.panel("plan-mode")}`));
    t.check(
      (await s.rows()).some((row) => row.kind === "tool" && /"type":"plan"/u.test(row.content)),
      "the plan did not come back as a result card",
    );
    await s.press("plan-mode", /^approve$/u);
    await until("the plan to be approved", async () =>
      (await s.panel("plan-mode")).includes("Phase: approved"),
    );
    await s.say("carry on with the plan");
    await sleep(1500);
    const todos = (await s.client.rpc("client.runtime.open", {})).todos ?? [];
    t.check(
      todos[0]?.name === PLAN.title &&
        JSON.stringify(todos[0]?.items?.map((item) => item.content)) ===
          JSON.stringify(PLAN.steps.map((step) => step.text)),
      `the todo list does not hold the plan's steps: ${JSON.stringify(todos)}`,
    );
  },
};

const taskScenario = {
  id: "deep.task-runner",
  plugin: "task-runner",
  title: "task-runner: list, run, a failing run, a background run, and the /tasks panel Run button",
  scripts: {
    "list the tasks": { steps: [{ tool: "tasks.list", args: {} }], final: "Those are the tasks." },
    "build it": {
      steps: [{ tool: "tasks.run", args: { name: "make:build" } }],
      final: "The build finished.",
    },
    "run the check": {
      steps: [{ tool: "tasks.run", args: { name: "make:check" } }],
      final: "The check failed.",
    },
    "start the slow task": {
      steps: [{ tool: "tasks.run", args: { name: "make:slow", background: true } }],
      final: "Started it in the background.",
    },
    "read the slow task": {
      steps: [{ tool: "tasks.output", args: { job: "t3", waitSeconds: 10 } }],
      final: "It is done.",
    },
  },
  async run(t) {
    const s = await open(t, {
      plugin: "task-runner",
      scripts: taskScenario.scripts,
      args: ["--allow-files", "."],
      settings: { favorites: ["build"], waitSeconds: 5 },
      setup: (ws) => {
        writeFileSync(
          join(ws, "Makefile"),
          [
            "## Compile the project",
            "build:",
            "\t@echo compiling; sleep 0.5; echo 'compiled 12 files'",
            "## Typecheck (fails on purpose)",
            "check:",
            "\t@echo 'error: type mismatch' >&2; exit 3",
            "slow:",
            "\t@sleep 3; echo 'slow done'",
            "",
          ].join("\n"),
        );
        writeFileSync(
          join(ws, "package.json"),
          JSON.stringify({ scripts: { dev: "vite", lint: "oxlint" } }),
        );
      },
    });
    for (const prompt of [
      "list the tasks",
      "build it",
      "run the check",
      "start the slow task",
      "read the slow task",
    ])
      await t.step(prompt, () => s.say(`please ${prompt}`));
    const results = await s.results();
    t.check(
      sawIn(results, /make:build/u) && sawIn(results, /package\.json:lint/u),
      "tasks.list lacks the make and package.json tasks",
    );
    t.check(
      sawIn(results, /compiled 12 files/u) && sawIn(results, /"exitCode":0/u),
      "the build did not run to exit 0 with its output",
    );
    t.check(
      sawIn(results, /"exitCode":2/u) && sawIn(results, /type mismatch/u),
      "the failing check did not come back with make's exit code 2",
    );
    t.check(
      sawIn(results, /"status":"running"/u) && sawIn(results, /slow done/u),
      "the slow task was not left running, then read when finished",
    );
    await s.command("tasks");
    const panel = await s.panel("tasks");
    t.check(
      panel.includes("Favorites (1)") &&
        panel.includes("package.json (2)") &&
        panel.includes("exit 2"),
      `/tasks does not group the tasks and show the last exits: ${panel}`,
    );
    await s.press("tasks", /^run:make:build$/u);
    await until("the started notice", async () =>
      (await s.panel("tasks")).includes("Started build (t4)"),
    );
    await sleep(1500);
    await s.press("tasks", /^refresh$/u);
    await until("the finished run", async () =>
      (await s.panel("tasks")).includes("compiled 12 files"),
    );
  },
};

const SOURCE = [
  "export class Server {",
  "  port = 8080;",
  "  start(): void {",
  "    this.listen(this.port);",
  "  }",
  "  listen(port: number): void {}",
  "}",
  "",
  "export function boot(server: Server): number {",
  "  server.start();",
  '  return server.port + "!";',
  "}",
  "",
].join("\n");
const AT = SOURCE.indexOf("start()");
const codeScenario = {
  id: "deep.code-intelligence",
  plugin: "code-intelligence",
  title:
    "code-intelligence: diagnostics, references, symbols and a rename diff over a TypeScript project",
  scripts: {
    "check the types": { tool: "code.diagnostics", args: { file: "src/server.ts" } },
    "who calls start": { tool: "code.references", args: { file: "src/server.ts", position: AT } },
    "list the symbols": { tool: "code.symbols", args: { query: "s" } },
    "rename start": {
      tool: "code.rename",
      args: { file: "src/server.ts", position: AT, name: "run" },
    },
  },
  async run(t) {
    const s = await open(t, {
      plugin: "code-intelligence",
      scripts: codeScenario.scripts,
      setup: (ws) => {
        mkdirSync(join(ws, "src"), { recursive: true });
        writeFileSync(join(ws, "src/server.ts"), SOURCE);
        writeFileSync(
          join(ws, "tsconfig.json"),
          JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
        );
      },
    });
    for (const prompt of Object.keys(codeScenario.scripts)) {
      await t.step(prompt, async () => {
        await s.say(prompt);
        await sleep(2500);
      });
    }
    const results = await s.results();
    t.check(
      sawIn(results, /TS2322/u),
      `code.diagnostics did not report the type error:\n${results.join("\n").slice(0, 800)}`,
    );
    t.check(sawIn(results, /server\.start/u), "code.references did not list the call");
    t.check(sawIn(results, /Server/u), "code.symbols did not find the class");
    t.check(sawIn(results, /@@ -/u), "code.rename did not propose a diff");
  },
};

const goalScenario = {
  id: "deep.goal",
  plugin: "goal",
  title:
    "goal: /goal lifecycle (set, pause, resume, budget, complete, drop) and the checkpoint and complete tools",
  scripts: {
    "PE-CHECKPOINT": {
      steps: [
        { tool: "goal-checkpoint", args: { progressNote: "read the code", outcome: "checkpoint" } },
      ],
      final: "Progress recorded.",
    },
    "PE-COMPLETE": {
      steps: [
        { tool: "goal-complete", args: { evidence: "checked every requirement against the tree" } },
      ],
      final: "Goal complete.",
    },
  },
  async run(t) {
    const s = await open(t, { plugin: "goal", scripts: goalScenario.scripts });
    const panel = async (pattern, what) =>
      until(
        what,
        async () => pattern.test(await s.panel("goal-progress")) && s.panel("goal-progress"),
        15000,
      ).catch(async () => t.fail(`${what}; panel: ${await s.panel("goal-progress")}`));
    await t.step("/goal <objective> --budget starts it", async () => {
      await s.command("goal", "Make the build green --budget 200k");
      const text = await panel(/Workflow: active/u, "the goal never became active");
      t.check(
        text.includes("Make the build green") && text.includes("/200000"),
        `goal panel: ${text}`,
      );
    });
    // The command also starts the agent; let that turn end before the next command.
    await sleep(3000);
    await t.step("pause, resume, budget", async () => {
      await s.command("goal", "pause");
      await panel(/Workflow: paused/u, "pause did not pause");
      await s.command("goal", "resume");
      await panel(/Workflow: active/u, "resume did not reactivate");
      await s.command("goal", "budget 300k");
      await panel(/\/300000/u, "budget 300k did not change the budget");
    });
    await t.step("the agent records a checkpoint", async () => {
      await s.say("PE-CHECKPOINT");
      const results = await s.results();
      t.check(
        sawIn(results, /"phase":"active"/u) && sawIn(results, /"progressNote":"read the code"/u),
        `goal-checkpoint did not record the note on the active goal:\n${results.join("\n")}`,
      );
    });
    await t.step("the agent completes with evidence", async () => {
      await s.say("PE-COMPLETE");
      await panel(/Workflow: complete/u, "goal-complete did not complete the goal");
    });
    await t.step("a new goal can be dropped", async () => {
      await s.command("goal", "Another objective");
      await panel(/Another objective/u, "a second goal did not start");
      await s.command("goal", "drop");
      await until(
        "the panel to clear",
        async () => !(await s.panel("goal-progress")).includes("Another objective"),
        15000,
      );
    });
  },
};

const notificationsScenario = {
  id: "deep.notifications",
  plugin: "notifications",
  title:
    "notifications: /notifications shows the policy, saves a changed one, and a finished turn is reported",
  scripts: { hello: { steps: [], final: "Hello back." } },
  async run(t) {
    const s = await open(t, { plugin: "notifications", scripts: notificationsScenario.scripts });
    await s.command("notifications");
    const first = await s.panel("notifications");
    t.check(/Ready/u.test(first) && /run\.completed/u.test(first), `status panel: ${first}`);
    await t.step("saving a changed policy is accepted and shown", async () => {
      const text = first.split(" | ").find((part) => part.startsWith("{"));
      const policy = JSON.parse(text);
      policy.priority = "high";
      // Terminal only: the native channel would put a real banner on the machine running the test.
      policy.channels = ["terminal"];
      await s.press("notifications", /^preferences$/u, {
        kind: "input",
        text: JSON.stringify(policy),
      });
      await s.press("notifications", /^save$/u);
      await until(
        "the saved policy",
        async () => /"priority":"high"/u.test(await s.panel("notifications")),
        15000,
      ).catch(async () => t.fail(`policy not saved; panel: ${await s.panel("notifications")}`));
    });
    await t.step("a finished turn is reported (terminal channel)", async () => {
      await s.say("hello");
      await until(
        "a Run completed entry",
        async () => /Run completed/u.test(await s.panel("notifications")),
        15000,
      ).catch(async () => t.fail(`no completion entry; panel: ${await s.panel("notifications")}`));
    });
  },
};

const webScenario = {
  id: "deep.search-fetch",
  plugin: "search-fetch",
  title:
    "search-fetch: web.fetch reads a page from a loopback server (text, paging) and refuses a bad URL",
  scripts: {},
  async run(t) {
    const server = createServer((request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(
        request.url === "/long"
          ? `<p>${"alpha ".repeat(4000)}</p>`
          : "<html><title>Fixture page</title><body><h1>Pelican Brief</h1><p>The quick fixture text.</p></body></html>",
      );
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    t.onDone(() => server.close());
    const { port } = server.address();
    const scripts = {
      "fetch the page": {
        steps: [{ tool: "web.fetch", args: { url: `http://127.0.0.1:${port}/` } }],
        final: "Fetched.",
      },
      "fetch the long page": {
        steps: [
          { tool: "web.fetch", args: { url: `http://127.0.0.1:${port}/long`, maxBytes: 2000 } },
        ],
        final: "Fetched long.",
      },
      "fetch nonsense": {
        steps: [{ tool: "web.fetch", args: { url: "not a url" } }],
        final: "Tried.",
      },
    };
    const s = await open(t, {
      plugin: "search-fetch",
      scripts,
      // The fetch destination is host configuration (Plugins -> Network destinations); the package only names it.
      settings: async ({ peer }) => {
        const list = await peer.setNetworkDestination({
          id: "web-pages",
          url: `http://127.0.0.1:${port}/`,
          method: "GET",
          urlPrefix: true,
          allowPrivateAddresses: true,
          loopbackDevelopment: true,
          credentialReference: null,
        });
        const { revision } = list.find((entry) => entry.id === "web-pages");
        return { fetch: { destinationId: "web-pages", destinationRevision: revision } };
      },
    });
    for (const prompt of Object.keys(scripts)) await t.step(prompt, () => s.say(prompt));
    const results = await s.results();
    t.check(
      sawIn(results, /Pelican Brief/u) && sawIn(results, /quick fixture text/u),
      `web.fetch did not return the page text:\n${results.join("\n").slice(0, 800)}`,
    );
    t.check(
      sawIn(results, /truncated|nextOffset|offset/iu),
      "a long page was not cut with a way to continue (offset)",
    );
    t.check(
      results.length >= 3 && !existsSync(join(s.workspace, "not a url")),
      "the bad URL produced no result row",
    );
  },
};

/** One scenario per daily-coding plugin; `plugins` lets `--plugins <plugin>` find it. */
export function deepScenarios() {
  return [
    gitScenario,
    goalScenario,
    planScenario,
    taskScenario,
    codeScenario,
    costGuardScenario,
    notificationsScenario,
    webScenario,
    codeTourScenario,
    sshHostsScenario,
    screenshotScenario,
  ].map((scenario) => ({ ...scenario, tier: "deep", timeoutMs: 180000, title: scenario.title }));
}
