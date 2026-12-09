// Ctrl+C always leaves, promptly, from every state, and leaves no process of the home behind
// (only the detached runtime may stay, by design).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sleep } from "../lib/session.mjs";

const LIMIT_MS = 2000;
const read = { tool: "read", args: { path: "notes.txt", range: null } };

async function ready(t, opts) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  return app;
}

/** Full command lines of every process that carries this home's path (lib's processesOf cuts them at 160 characters). */
async function homeProcesses(root) {
  const { stdout } = await promisify(execFile)("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  return stdout
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/u.exec(line))
    .filter(
      (m) =>
        m && m[2].includes(root) && !m[2].includes("driver.py") && Number(m[1]) !== process.pid,
    )
    .map((m) => ({ pid: Number(m[1]), command: m[2] }));
}
const isRuntime = (p) => /packages\/runtime\/src\/main\.js/u.test(p.command);

async function quitsPromptly(app, from, t) {
  const t0 = Date.now();
  await app.type("\x03");
  while (!app.exited) {
    expect(Date.now() - t0 < 15000, `Ctrl+C ${from}: the client never exited`);
    await sleep(25);
  }
  const ms = Date.now() - t0;
  expect(ms < LIMIT_MS, `Ctrl+C ${from} took ${ms} ms (limit ${LIMIT_MS} ms)`);
  // Nothing but the detached runtime may remain.
  for (
    let i = 0;
    i < 60 && (await homeProcesses(t.fixture.root)).some((p) => !isRuntime(p));
    i += 1
  )
    await sleep(100);
  const strays = (await homeProcesses(t.fixture.root)).filter((p) => !isRuntime(p));
  expect(
    strays.length === 0,
    `orphans after exit: ${strays.map((p) => `${p.pid} ${p.command.slice(0, 120)}`).join("; ")}`,
  );
  return { ms };
}

/** Waits until the fake model has been asked something (a turn is in flight). */
async function waitForRequest(t, text) {
  for (let i = 0; i < 300; i += 1) {
    if (t.fixture.model.log().includes(text)) return;
    await sleep(100);
  }
  throw new Error(`the model was never asked for "${text}"`);
}

const turnFixture = { scripts: { "loop forever": { steps: [read], loop: true } } };

export default [
  {
    id: "quit.idle",
    area: "quit",
    title: "Ctrl+C from the idle composer exits within 2 s with no orphans",
    async run(t) {
      const app = await ready(t);
      await quitsPromptly(app, "from idle", t);
    },
  },
  {
    id: "quit.modal",
    area: "quit",
    title: "Ctrl+C with a modal open (palette, settings) exits within 2 s",
    async run(t) {
      for (const [open, shows] of [
        ["\x10", "Command palette"],
        ["\x1b[112;6u", "Command palette"],
        ["/settings", "Search settings"],
      ]) {
        const app = await ready(t);
        await t.step(`open ${shows}`, async () => {
          if (open.startsWith("/")) {
            await app.type(open);
            await app.waitFor(open);
            await app.expectStable(undefined, { ms: 300 });
            await app.press("Enter");
          } else await app.type(open);
          await app.waitFor(shows);
        });
        await t.step("Ctrl+C", () => quitsPromptly(app, `with ${shows} open`, t));
      }
    },
  },
  {
    id: "quit.mid-turn",
    area: "quit",
    title: "Ctrl+C while a turn is running (held on an approval) exits within 2 s",
    fixture: turnFixture,
    async run(t) {
      writeFileSync(join(t.fixture.workspace, "notes.txt"), "alpha\nbeta\n");
      const app = await ready(t);
      await app.type("please loop forever");
      await app.waitFor("please loop forever");
      await app.press("Enter");
      await t.step("the turn is in flight", () => waitForRequest(t, "loop forever"));
      await quitsPromptly(app, "mid-turn", t);
    },
  },
  {
    id: "quit.mid-resize",
    area: "quit",
    title: "Ctrl+C in the middle of a resize storm exits within 2 s",
    async run(t) {
      const app = await ready(t);
      for (const [cols, rows] of [
        [250, 70],
        [45, 60],
        [150, 44],
        [80, 24],
      ])
        await app.resize(cols, rows);
      await quitsPromptly(app, "mid-resize", t);
    },
  },
  {
    id: "quit.runtime-stuck",
    area: "quit",
    title: "Ctrl+C exits within 2 s even when the runtime is frozen",
    async run(t) {
      const app = await ready(t);
      const runtime = (await homeProcesses(t.fixture.root)).find(isRuntime);
      expect(runtime, "no runtime process found for this home");
      process.kill(runtime.pid, "SIGSTOP");
      try {
        await app.type("stuck draft");
        await app.waitFor("stuck draft");
        await app.type("\x03"); // the first Ctrl+C only clears the draft
        await app.waitGone("stuck draft");
        await quitsPromptly(app, "with a frozen runtime", t);
      } finally {
        process.kill(runtime.pid, "SIGCONT");
      }
    },
  },
];
