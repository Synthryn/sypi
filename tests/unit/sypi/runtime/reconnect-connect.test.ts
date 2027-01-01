import { fork } from "node:child_process";
import type * as ChildProcessModule from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { privateSessions } from "../../../../apps/sypi/src/features/private/session.ts";
import { connectRuntimeFor, runtimeFolders } from "../../../../apps/sypi/src/runtime/open.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { handClock } from "../testing/hand-clock.ts";
import {
  ACCESS,
  cleanup,
  connectTo,
  EXTENSIONS,
  newClient,
  state,
  theirRuntime,
  workspace,
} from "./connect-only-fixture.ts";
import { textsOf } from "./offline-runtime-fixture.ts";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>();
  return { ...actual, fork: vi.fn<typeof actual.fork>(actual.fork) };
});

it("waits for someone else's runtime to come back and never starts one", async () => {
  const theirs = await theirRuntime();
  const hands = handClock();
  const client = newClient();
  const args = connectTo(state);
  const privates = privateSessions(() => false);
  const open = (folder: string, sessionId?: string, signal?: AbortSignal) =>
    connectRuntimeFor(
      args,
      folder,
      client,
      250,
      ACCESS,
      EXTENSIONS,
      () => "",
      privates.named(sessionId),
      undefined,
      signal,
    );
  const session = withWorkspaceSwitch({
    initial: await open(workspace),
    open: (...target) => hands.during(open(...target)),
    admit: (folder) => hands.during(runtimeFolders(args, folder).then(() => undefined)),
    released: () => Promise.resolve(),
    notices: client,
    clock: hands,
  });
  cleanup.push(() => session.close());
  const id = session.sessionId ?? "";
  const texts = () => textsOf(client, id).join("\n");
  expect(await session.control.send("first")).toMatchObject({ ok: true });
  await eventually(() => expect(texts()).toContain("answer 1"));
  await eventually(async () => expect((await session.exit.state()).active).toBe(false));
  const credential = readFileSync(join(state, "runtime-user.token"), "utf8");

  await theirs.app.close();
  await eventually(() => expect(texts()).toContain("Lost the connection"));
  const left = readdirSync(state).toSorted();
  await hands.pass(40_000);
  expect(client.get().reconnect).toEqual({ state: "waiting", seconds: 20 });
  expect(vi.mocked(fork)).not.toHaveBeenCalled();
  expect(readdirSync(state).toSorted()).toEqual(left);

  const again = await theirRuntime();
  expect(readFileSync(join(state, "runtime-user.token"), "utf8")).not.toBe(credential);
  await hands.pass(20_000);
  await eventually(() => expect(texts()).toContain("Reconnected"));
  expect(session.sessionId).toBe(id);
  expect(await session.control.send("second")).toMatchObject({ ok: true });
  await eventually(() => expect(again.requests).toHaveLength(1));
  expect(again.requests[0]).toContain("first");
  // Where it is connected to was said at the start.
  expect(texts().split("Connected to the runtime at")).toHaveLength(2);
  expect(vi.mocked(fork)).not.toHaveBeenCalled();
});
