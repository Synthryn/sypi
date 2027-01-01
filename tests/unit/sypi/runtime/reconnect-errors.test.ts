import { describe, expect, it } from "vitest";
import { LastingFailure } from "../../../../packages/client/src/lasting-failure.ts";
import { PrivateRuntimeRpcError } from "../../../../packages/client/src/remote-profile-peer/wire.ts";
import { SignInRefused } from "../../../../packages/client/src/sign-in-refused.ts";
import { FOLDER_REFUSED } from "../../../../packages/protocol/src/private-stream.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { handClock } from "../testing/hand-clock.ts";
import { scene } from "./reconnect-fixture.ts";

const MINUTE = 60_000;
const system = (code: string) => Object.assign(new Error(`connect ${code}`), { code });

/** A window that has lost its runtime, whose tries fail with `error` while there is one. */
async function failing(first: Error) {
  let error: Error | undefined = first;
  let asked = 0;
  const hands = handClock();
  const runtime = await scene();
  const a = await runtime.window({
    hands,
    admit: async () => {
      asked++;
      if (error !== undefined) throw error;
    },
  });
  a.line.cut();
  await eventually(() => expect(a.texts()).toContain("Lost the connection"));
  await hands.settled();
  return {
    hands,
    a,
    asked: () => asked,
    cure: () => {
      error = undefined;
    },
  };
}

describe("a window that cannot come back", () => {
  it.each([
    { what: "nobody listens", error: system("ECONNREFUSED") },
    { what: "the socket is not there yet", error: system("ENOENT") },
    { what: "the sign-in was refused", error: new SignInRefused() },
    {
      what: "the runtime finishes its work before it leaves",
      error: new PrivateRuntimeRpcError("runtime is draining admitted work", -32011),
    },
    { what: "the runtime did not start", error: new Error("Runtime startup failed: exit 1") },
  ])("tries again when $what", async ({ error }) => {
    const { hands, a, asked, cure } = await failing(error);
    await hands.pass(7_000);
    expect(asked()).toBe(4);
    expect(a.texts()).not.toContain("Could not reconnect");
    cure();
    await hands.pass(8_000);
    await a.reconnected();
  });

  it.each([
    {
      what: "the system refuses access",
      error: new Error("could not connect", { cause: system("EACCES") }),
      says: "could not connect",
    },
    {
      what: "an older SyPi is in use",
      error: new LastingFailure("An older version of SyPi is still running."),
      says: "An older version of SyPi is still running",
    },
    {
      what: "the runtime refuses the folder",
      error: new PrivateRuntimeRpcError("that folder holds its own data", FOLDER_REFUSED),
      says: "that folder holds its own data",
    },
  ])("says why at once when $what, and tries no more", async ({ error, says }) => {
    const { hands, a, asked } = await failing(error);
    expect(a.texts()).toContain(`Could not reconnect: ${says}`);
    await hands.pass(60 * MINUTE);
    expect([asked(), hands.timers()]).toEqual([1, 0]);
  });
});

describe("a change of folder and a lost connection", () => {
  it("refuses to move while it is not connected, and goes on trying", async () => {
    const { hands, a, cure } = await failing(system("ECONNREFUSED"));
    expect(await a.session.control.changeDirectory?.("/elsewhere")).toEqual({
      ok: false,
      reason: "the runtime is not connected; move once SyPi has reconnected",
    });
    cure();
    await hands.pass(1_000);
    await a.reconnected();
    expect(a.session.sessionId).toBe(a.id);
  });

  it("comes back to its session when neither folder could be opened", async () => {
    const hands = handClock();
    const runtime = await scene();
    const a = await runtime.window({ hands, released: () => a.line.down() });
    await a.ask("first of A");
    const moved = await a.session.control.changeDirectory?.(runtime.workspace);
    expect(moved).toMatchObject({ ok: false });
    await hands.settled();
    expect(a.texts()).toContain("Lost the connection");
    await a.line.up();
    await hands.pass(1_000);
    await a.reconnected();
    expect(a.session.sessionId).toBe(a.id);
    await a.ask("second of A");
    expect(runtime.requests.at(-1)).toContain("first of A");
  });
});
