import { samplePng } from "./png.ts";
import type { FixtureEntry, FixtureScript, FixtureTurn } from "./runtime.ts";
import { bigdiff, hunks } from "./hunks.ts";
import { wrapped } from "./wrapped.ts";
import { catalog } from "./catalog.ts";
import { codemode } from "./codemode.ts";
import { goalActive, goalComplete, goalPaused, hostScenes } from "./goal.ts";
import { plugins } from "./plugins.ts";
import { polish } from "./polish.ts";
import { pages } from "./pages.ts";
import { surfaces } from "./surfaces.ts";
import { todos } from "./todos.ts";
import { web } from "./web.ts";

const WORDS = (
  "the quick agent reads a file then plans an edit while the terminal stays calm and every " +
  "token arrives in order so the transcript can be checked line by line without any surprise"
).split(" ");

/** `count` words starting at `seed`; the same arguments always give the same text. */
export function prose(count: number, seed = 0): string {
  return Array.from({ length: count }, (_, i) => WORDS[(seed + i * 7) % WORDS.length]).join(" ");
}

const lines = (count: number, label: string): string[] =>
  Array.from(
    { length: count },
    (_, i) => `${label} ${String(i + 1).padStart(4, "0")}: ${prose(6, i)}\n`,
  );

const answer: FixtureScript = {
  async run(turn) {
    turn.begin("Explain how the fixture works.");
    await turn.say("assistant-1", "assistant", `${prose(40)}.`);
  },
};

/** A reply with inline code, a link and a fenced block: what the context menus offer items for. */
const markdown: FixtureScript = {
  async run(turn) {
    turn.begin("Show me the entry point and where the docs are.");
    await turn.say(
      "assistant-1",
      "assistant",
      "The entry point is `src/app.ts:1`. The docs live at https://example.com/docs.\n\n```ts\nexport const greeting = 'hello';\n```\n\nRun it with `pnpm test`.",
    );
  },
};

const thinking: FixtureScript = {
  async run(turn) {
    turn.begin("What should I check first?");
    await turn.say("thinking-1", "reasoning", `${prose(30, 3)}.`, 20);
    await turn.say("assistant-1", "assistant", `${prose(24, 5)}.`);
  },
};

/** A package's own question to the model (the git commit message request) and the model's JSON reply. */
const packageAsk: FixtureScript = {
  async run(turn) {
    turn.begin(
      "[Package local:sypi-commit-demo/commit-demo]\nWrite a Conventional Commit message for the staged change.",
    );
    await turn.say(
      "assistant-1",
      "assistant",
      '{"type":"fix","scope":"notes","subject":"update notes wording","body":""}',
    );
  },
};

const tools: FixtureScript = {
  async run(turn) {
    turn.begin("Add a greeting to src/app.ts and run the tests.");
    await turn.say("assistant-1", "assistant", "I will read the file first. ");
    turn.todos([
      {
        name: "Greeting",
        items: [
          { content: "Read src/app.ts", status: "in_progress" },
          { content: "Change the greeting", status: "pending" },
          { content: "Run the tests", status: "pending" },
        ],
      },
    ]);
    turn.intent("tool-read-1", "Reading the app entry point");
    await turn.tool("tool-read-1", "read", "read src/app.ts", lines(12, "app"));
    const decision = await turn.approve("approval-1", {
      tool: "edit",
      arguments:
        "path: src/app.ts\nold: export const greeting = 'hi';\nnew: export const greeting = 'hello';",
      scope: "edits to src/app.ts in this workspace",
    });
    const edit = "- export const greeting = 'hi';\n+ export const greeting = 'hello';\n";
    if (decision === "approved") {
      await turn.tool("tool-edit-1", "edit", "edit src/app.ts", [edit]);
    } else {
      await turn.tool("tool-edit-1", "edit", "edit src/app.ts", [], {
        status: "failed",
        error: `edit ${decision}`,
      });
    }
    await turn.tool("tool-bash-1", "bash", "bash pnpm test", lines(400, "test"), undefined, 5);
    await turn.say("assistant-2", "assistant", `${prose(16, 2)}.`);
  },
};

const reading = (value: object): string[] => [JSON.stringify(value)];

const results: FixtureScript = {
  async run(turn) {
    turn.begin("Look inside the archive, the database and the PDF.");
    await turn.say("assistant-1", "assistant", "Reading them with the reader package. ");
    await turn.tool(
      "tool-zip-1",
      "reader-formats-archive-list",
      "{}",
      reading({
        kind: "zip",
        path: "s.zip",
        size: 18432,
        count: 6,
        summary: "zip archive, 6 entries (4 files)",
        text: "",
        truncated: false,
        meta: [{ key: "comment", value: "release bundle" }],
        columns: [],
        rows: [],
        entries: [
          { path: "src/", size: 0, dir: true },
          { path: "src/app.ts", size: 2048, dir: false },
          { path: "src/util/", size: 0, dir: true },
          { path: "src/util/text.ts", size: 812, dir: false },
          { path: "README.md", size: 3300, dir: false },
          { path: "package.json", size: 410, dir: false },
        ],
      }),
    );
    await turn.tool(
      "tool-db-1",
      "reader-formats-sqlite-query",
      "{}",
      reading({
        kind: "sqlite",
        path: "t.db",
        size: 8192,
        count: 3,
        summary: "3 rows",
        text: "",
        truncated: true,
        meta: [],
        columns: ["id", "name", "state"],
        rows: [
          ["1", "alpha", "✓ ready"],
          ["2", "beta-longer", "✗ failed"],
          ["3", "gamma", "● running"],
        ],
        entries: [],
      }),
    );
    await turn.tool(
      "tool-json-1",
      "status-probe",
      "{}",
      reading({
        status: "ok",
        latencyMs: 41,
        regions: [
          { name: "eu", up: true },
          { name: "us", up: false },
        ],
        limits: { rpm: 60, burst: { size: 10 } },
      }),
    );
    await turn.say("assistant-2", "assistant", `${prose(10, 4)}.`);
  },
};

const images: FixtureScript = {
  async run(turn) {
    turn.begin("Screenshot the login page.");
    await turn.say("assistant-1", "assistant", "Capturing the page. ");
    const shot = [
      { type: "text", text: "login page, 160x100" },
      { type: "image", data: samplePng().toString("base64"), mimeType: "image/png" },
    ];
    await turn.tool("tool-shot-1", "mcp__browser__screenshot", "screenshot login", [
      JSON.stringify(shot),
    ]);
    await turn.say("assistant-2", "assistant", `${prose(14, 2)}.`);
  },
};

const parallel: FixtureScript = {
  async run(turn) {
    turn.begin("Read the three config files.");
    await turn.say("assistant-1", "assistant", "Reading all three at once. ");
    await Promise.all([
      turn.tool("tool-read-1", "read", "read a.toml", lines(6, "a"), undefined, 40),
      turn.tool("tool-read-2", "read", "read b.toml", lines(3, "b"), undefined, 70),
      turn.tool("tool-read-3", "read", "read c.toml", lines(9, "c"), undefined, 30),
    ]);
    await turn.say("assistant-2", "assistant", `${prose(12, 1)}.`);
  },
};

const failure: FixtureScript = {
  async run(turn) {
    turn.begin("Run the build.");
    await turn.say("assistant-1", "assistant", "Running the build. ");
    await turn.tool("tool-bash-1", "bash", "bash pnpm build", lines(5, "build"), {
      status: "failed",
      error: "exit code 2",
    });
    await turn.say("assistant-2", "assistant", "The build failed; see the output above.");
    turn.finish("failed");
  },
};

const cancellation: FixtureScript = {
  async run(turn) {
    turn.begin("Write a very long essay.");
    const writing = turn.say("assistant-1", "assistant", prose(400));
    writing.catch(() => undefined); // it is cut off by the stop below
    await Promise.race([writing, turn.sleep(300)]);
    turn.stop();
  },
};

/** One long answer at 100 words per second (the performance budgets' streaming rate), about 20 s. */
export const STREAM_WORDS = 2000;

const stream: FixtureScript = {
  async run(turn) {
    turn.begin("Stream a long answer.");
    await turn.say("assistant-1", "assistant", `${prose(STREAM_WORDS)}.`, 10);
  },
};

/** The model asks three questions (single, multiple, free text); each answers itself if left alone. */
const QUESTION_TIMEOUT_MS = 120_000;

const asking: FixtureScript = {
  async run(turn) {
    turn.begin("Set up a new project for me.");
    await turn.say("assistant-1", "assistant", "Before I start I need a few decisions. ");
    await turn.asks.ask("ask-1", {
      mode: "single",
      question: "Which package manager should the project use?",
      options: [
        { label: "pnpm", description: "Fast installs and a strict, shared store." },
        { label: "npm", description: "Ships with Node; no extra setup." },
        { label: "yarn", description: null },
      ],
      recommended: ["pnpm"],
      timeoutMs: QUESTION_TIMEOUT_MS,
    });
    await turn.asks.ask("ask-2", {
      mode: "multiple",
      question: "Which checks should run before every commit?",
      options: [
        { label: "Lint", description: "Static analysis of the source." },
        { label: "Types", description: "The type checker, without emitting files." },
        { label: "Tests", description: "The unit test suite." },
      ],
      recommended: ["Lint", "Types"],
      timeoutMs: QUESTION_TIMEOUT_MS,
    });
    await turn.asks.ask("ask-3", {
      mode: "text",
      question: "What should the project be called?",
      timeoutMs: QUESTION_TIMEOUT_MS,
    });
    await turn.say("assistant-2", "assistant", `Thanks, that settles it. ${prose(10, 4)}.`);
  },
};

/** The model starts a build and a watcher in the background, carries on, and one job ends while the other keeps running. */
const jobs: FixtureScript = {
  async run(turn) {
    turn.begin("Build the project and keep the tests running.");
    await turn.say("assistant-1", "assistant", "I will start both in the background. ");
    turn.intent("tool-job-1", "Starting the build in the background");
    await turn.tool("tool-job-1", "command", "pnpm run build (background)", [
      "started job job-build\n",
    ]);
    const build = turn.jobs.start("job-build", "tool-job-1", "pnpm run build");
    await turn.tool("tool-job-2", "command", "pnpm test --watch (background)", [
      "started job job-tests\n",
    ]);
    const tests = turn.jobs.start("job-tests", "tool-job-2", "pnpm test --watch");
    for (const line of lines(4, "build")) {
      await turn.sleep(300);
      build.write(line);
    }
    tests.write("watching for changes\n");
    await turn.sleep(300);
    build.end(0);
    await turn.say(
      "assistant-2",
      "assistant",
      `The build passed; tests keep running. ${prose(12, 2)}.`,
    );
    await turn.sleep(JOB_HOLD_MS);
  },
};
const JOB_HOLD_MS = 600_000;

export const HISTORY_LENGTH = 10_000;

const history: FixtureScript = {
  history: (): FixtureEntry[] =>
    Array.from(
      { length: HISTORY_LENGTH },
      (_, i): FixtureEntry =>
        i % 2 === 0
          ? {
              id: `history-${i}`,
              kind: "user",
              status: "completed",
              content: `Question ${i}: ${prose(8, i)}?`,
            }
          : {
              id: `history-${i}`,
              kind: "assistant",
              status: "completed",
              content: `Answer ${i}: ${prose(24, i)}.`,
            },
    ),
  async run(turn: FixtureTurn) {
    turn.begin("And one more question?");
    await turn.say("assistant-1", "assistant", `${prose(14, 9)}.`);
  },
};

/** A reply with a block that names its file and a shell block: what the code block toolbar offers. */
const code: FixtureScript = {
  async run(turn) {
    turn.begin("How do I add the greeting and check it?");
    await turn.say(
      "assistant-1",
      "assistant",
      "Add the greeting to `src/app.ts`:\n\n```ts\nexport const greeting = 'hello';\n```\n\nThen run the checks from the project root:\n\n```sh\n$ pnpm test\n$ pnpm lint\n```",
    );
  },
};

/** A reply with a Mermaid flowchart: drawn as a picture on a graphics route, code elsewhere. */
const diagram: FixtureScript = {
  async run(turn) {
    turn.begin("Draw how a request flows.");
    await turn.say(
      "assistant-1",
      "assistant",
      "Here is the flow:\n\n```mermaid\nflowchart LR\n  A[Request] --> B{Valid?}\n  B -->|yes| C[Handle]\n  B -->|no| D[Reject]\n  C --> E[Respond]\n```\n\nA bad request never reaches the handler.",
    );
  },
};

export const FIXTURE_SCRIPTS = {
  answer,
  code,
  diagram,
  markdown,
  thinking,
  tools,
  results,
  images,
  parallel,
  failure,
  cancellation,
  history,
  stream,
  ask: asking,
  ...hostScenes,
  package: packageAsk,
  jobs,
  web,
  plugins,
  polish,
  codemode,
  catalog,
  surfaces,
  pages,
  "goal-active": goalActive,
  "goal-paused": goalPaused,
  "goal-complete": goalComplete,
  hunks,
  bigdiff,
  wrapped,
  todos,
} as const satisfies Record<string, FixtureScript>;

export type FixtureScriptName = keyof typeof FIXTURE_SCRIPTS;

export const FIXTURE_NAMES = Object.keys(FIXTURE_SCRIPTS) as FixtureScriptName[];

export function isFixtureName(name: string): name is FixtureScriptName {
  return name in FIXTURE_SCRIPTS;
}
