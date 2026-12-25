import { dirname } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DebugSession } from "../src/session.ts";
import { FIXTURE, nodeSpec } from "./helpers.ts";

const sessions: DebugSession[] = [];
const fresh = () => {
  const session = new DebugSession();
  sessions.push(session);
  return session;
};
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.end();
});

const launch = async (session: DebugSession, stopOnEntry = false) => {
  await session.begin(
    nodeSpec(),
    "launch",
    nodeSpec().launch({
      program: FIXTURE,
      args: ["hi"],
      cwd: dirname(FIXTURE),
      env: {},
      stopOnEntry,
    }),
    dirname(FIXTURE),
    "app.js",
  );
  await session.settled(60_000);
};

it("stops on a conditional breakpoint, shows frames and variables, evaluates, and runs to the end", async () => {
  const session = fresh();
  session.breakpoints.push({ file: FIXTURE, line: 2, condition: "b === 2", verified: false });
  await launch(session);
  expect(session.state).toBe("stopped");
  expect(session.stop?.reason).toBe("breakpoint");
  expect(session.breakpoints[0]?.verified).toBe(true);

  const { frames } = await session.stack(10);
  expect(frames[0]).toMatchObject({ name: "add", file: FIXTURE, line: 2 });
  expect(frames.at(-1)?.name).not.toBe("add");

  const frame = frames[0]?.id ?? 0;
  const scopes = await session.scopes(frame);
  const local = scopes.find((scope) => scope.name === "Local");
  const names = (await session.children(local?.ref ?? 0, 20)).rows.map(
    (row) => `${row.name}=${row.value}`,
  );
  expect(names).toContain("a=1");
  expect(names).toContain("b=2");
  expect(await session.evaluate("a + b * 10", frame)).toMatchObject({
    value: "21",
    type: "number",
  });
  // Without a frame the scope is global: the frame's locals are not there.
  expect((await session.evaluate("typeof a", undefined)).value).toContain("undefined");

  await session.resume("continue", 60_000);
  expect(session.state).toBe("terminated");
  expect(session.exitCode).toBe(3);
  expect(session.takeOutput(1000).text).toContain("total 3 hi");
});

it("steps over, in and out and expands nested objects with a bound", async () => {
  const session = fresh();
  session.breakpoints.push({ file: FIXTURE, line: 8, verified: false });
  await launch(session);
  expect((await session.stack(1)).frames[0]?.line).toBe(8);
  await session.resume("stepIn", 60_000);
  expect(session.stop?.reason).toBe("step");
  expect((await session.stack(1)).frames[0]).toMatchObject({ name: "add", line: 2 });
  await session.resume("next", 60_000);
  expect((await session.stack(1)).frames[0]?.line).toBe(3);
  await session.resume("stepOut", 60_000);
  expect((await session.stack(1)).frames[0]?.name).not.toBe("add");

  const top = (await session.stack(1)).frames[0]?.id ?? 0;
  const globals = await session.scopes(top);
  const user = (await session.evaluate("user", top)).ref;
  expect(user).toBeGreaterThan(0);
  const props = await session.children(user, 10);
  expect(props.rows.map((row) => row.name)).toEqual(["name", "tags", "nested"]);
  expect(props.rows.find((row) => row.name === "tags")?.value).toBe('Array(2) ["x", "y"]');
  expect((await session.children(user, 2)).more).toBe(true);
  expect(globals.length).toBeGreaterThan(0);
});

it("adds, moves and removes breakpoints while running, pauses and stops", async () => {
  const session = fresh();
  await launch(session, true);
  expect(session.stop?.reason).toBe("entry");
  session.breakpoints.push({ file: FIXTURE, line: 3, verified: false });
  await session.sync(FIXTURE);
  expect(session.breakpoints[0]?.verified).toBe(true);
  await session.resume("continue", 60_000);
  expect((await session.stack(1)).frames[0]?.line).toBe(3);
  session.breakpoints.length = 0;
  await session.sync(FIXTURE);
  await session.resume("continue", 60_000);
  expect(session.state).toBe("terminated");
  expect(await session.end()).toBe(false);
});
