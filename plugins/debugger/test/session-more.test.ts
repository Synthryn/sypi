import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";
import { DebugSession } from "../src/session.ts";
import { alive, FIXTURE, nodeAttach, nodeSpec } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const dir = dirname(FIXTURE);
const sessions: DebugSession[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.end();
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

const start = async (
  file: string,
  setup: (session: DebugSession) => void = () => {},
  wait = 60_000,
) => {
  const session = new DebugSession();
  sessions.push(session);
  setup(session);
  await session.begin(
    nodeSpec(),
    "launch",
    nodeSpec().launch({ program: file, args: [], cwd: dir, env: {}, stopOnEntry: false }),
    dir,
    file,
  );
  await session.settled(wait);
  return session;
};

it("a log message prints instead of stopping", async () => {
  const session = await start(FIXTURE, (s) =>
    s.breakpoints.push({
      file: FIXTURE,
      line: 8,
      logMessage: "i={i} total={total}",
      verified: false,
    }),
  );
  expect(session.state).toBe("terminated");
  const out = session.takeOutput(2000).text;
  expect(out).toContain("i=0 total=0");
  expect(out).toContain("i=2 total=1");
});

it("stops on an uncaught exception only when asked, naming the error", async () => {
  const file = resolve(dir, "throws.cjs");
  const quiet = await start(file);
  expect(quiet.state).toBe("terminated");
  expect(quiet.exitCode).toBe(1);
  expect(quiet.takeOutput(2000).text).toContain("bad input");

  const caught = await start(file, (s) => (s.exceptions = "uncaught"));
  expect(caught.state).toBe("stopped");
  expect(caught.stop?.reason).toBe("exception");
  expect(caught.stop?.text).toContain("bad input");
  // The first throw is caught, so only the second stops.
  expect((await caught.stack(1)).frames[0]?.line).toBe(2);
  expect(caught.takeOutput(2000).text).toContain("caught");
});

it("pauses a running program and its program dies with the adapter", async () => {
  const session = await start(resolve(dir, "loop.js"), undefined, 1);
  expect(session.state).toBe("running");
  // Paused before its own code runs, a program has no `process` yet: wait for its first line.
  let printed = "";
  while (!(printed += session.takeOutput(2000).text).includes("loop started")) await delay(10);
  await session.pause(60_000);
  expect(session.stop?.reason).toBe("pause");
  const pid = Number((await session.evaluate("process.pid", undefined)).value);
  expect(alive(pid)).toBe(true);
  session.kill();
  await eventually(() => expect(alive(pid)).toBe(false));
});

it("attaches to a running inspector and detaches without stopping it", async () => {
  const target = spawn(process.execPath, ["--inspect=127.0.0.1:0", resolve(dir, "loop.js")], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  children.push(target);
  const port = await new Promise<number>((done) =>
    target.stderr?.on("data", (data: Buffer) => {
      const found = /ws:\/\/127\.0\.0\.1:(\d+)/u.exec(data.toString());
      if (found) done(Number(found[1]));
    }),
  );
  const session = new DebugSession();
  sessions.push(session);
  session.breakpoints.push({ file: resolve(dir, "loop.js"), line: 2, verified: false });
  await session.begin(nodeSpec(), "attach", nodeAttach(port), dir, "attach");
  await session.settled(60_000);
  expect(session.state).toBe("stopped");
  expect((await session.stack(1)).frames[0]).toMatchObject({ name: expect.any(String), line: 2 });
  expect(Number((await session.evaluate("globalThis.ticks", 1)).value)).toBeGreaterThanOrEqual(0);
  expect(await session.end()).toBe(true);
  // A second debugger can still attach and read it: the detach stopped nothing.
  const again = new DebugSession();
  sessions.push(again);
  await again.begin(nodeSpec(), "attach", nodeAttach(port), dir, "attach");
  await again.pause(60_000);
  expect(Number((await again.evaluate("process.pid", undefined)).value)).toBe(target.pid);
});

it("refuses an inspector listing that points the debugger at another address", async () => {
  const listing = createServer((_request, response) => {
    response.end(JSON.stringify([{ webSocketDebuggerUrl: "ws://10.255.255.1:9229/abc" }]));
  });
  await new Promise<void>((done) => listing.listen(0, "127.0.0.1", done));
  try {
    const { port } = listing.address() as { port: number };
    const session = new DebugSession();
    sessions.push(session);
    await expect(
      session.begin(nodeSpec(), "attach", nodeAttach(port), dir, "attach"),
    ).rejects.toThrow("another address");
  } finally {
    listing.close();
  }
});
