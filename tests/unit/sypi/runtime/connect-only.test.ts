import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { restartAction } from "../../../../apps/sypi/src/features/quit/restart.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import type { Arguments, ToolAccess } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import { connectRuntimeFor } from "../../../../apps/sypi/src/runtime/open.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { chunk, textsOf } from "./offline-runtime-fixture.ts";

const ACCESS: ToolAccess = { files: "", fileWrites: "", commands: [], commandApproval: "ask" };
const EXTENSIONS = {
  policy: () => ({
    enableScope: "profile" as const,
    settleMode: "drain" as const,
    purgeOnRemove: false,
  }),
};
const cleanup: (() => Promise<void> | void)[] = [];
let root: string;
let state: string;
let workspace: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-guest-")));
  state = join(root, "theirs", "state");
  workspace = join(root, "project");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  mkdirSync(workspace);
  vi.stubEnv("SYPI_HOME", join(root, "mine"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
});

afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
  vi.unstubAllEnvs();
});

const connectTo = (directory: string): Arguments => ({
  stateDirectory: directory,
  connectOnly: true,
  workspace: undefined,
  config: undefined,
  fixture: undefined,
  fixtureApproval: undefined,
  fixtureProvider: false,
  fixtureScenario: undefined,
});

const newClient = (): ClientStore => createClientStore({ schedule: () => () => undefined });

/** Someone else's runtime: its model answers "answer N", held back while `hold` is set. */
async function theirRuntime() {
  const requests: string[] = [];
  let held: Promise<void> | undefined;
  const app = await startPrivateRuntimeApplication({
    stateDirectory: state,
    workspaceDirectory: workspace,
    idleTimeoutMs: 600_000,
    provider: {
      kind: "chat-completions",
      service: "cerebras",
      cerebras: { reasoningEffort: "low", clearThinking: true },
      label: "Offline",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "key", model: "qwen-3.8-27b" },
      fetcher: async (_url, init) => {
        requests.push(typeof init?.body === "string" ? init.body : "");
        const number = requests.length;
        const stopped = new Promise<never>((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
        await Promise.race([held, stopped]);
        return new Response(chunk(`answer ${number}`), {
          headers: { "content-type": "text/event-stream" },
        });
      },
    },
  });
  let left = false;
  const leaving = app.waitForIdle().then(() => {
    left = true;
    return undefined;
  });
  cleanup.push(async () => {
    await app.stopActiveWork();
    await app.waitForActiveDispatches();
    await app.close();
  });
  return {
    requests,
    hold() {
      let release!: () => void;
      held = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
    /** Whether it decides to exit within half a second; one asked to does so at once. */
    async leaves(): Promise<boolean> {
      // test-lint-allow no-real-sleep: a runtime that stays gives no event
      await Promise.race([leaving, delay(500)]);
      return left;
    },
    /** The window of the person it belongs to. */
    async window(client: ClientStore): Promise<RuntimeSession> {
      const session = await connectRuntime(
        { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
        workspace,
        client,
        { ...EXTENSIONS, checkout: undefined, interactive: true },
      );
      cleanup.push(() => session.close());
      return session;
    },
  };
}

async function guest(client: ClientStore, where = workspace, notices: string[] = []) {
  const session = await connectRuntimeFor(
    connectTo(state),
    where,
    client,
    250,
    ACCESS,
    EXTENSIONS,
    () => "",
    (text) => void notices.push(text),
  );
  cleanup.push(() => session.close());
  return session;
}

describe("a window on someone else's runtime (--connect)", () => {
  it("moves to another folder without asking the runtime to exit", async () => {
    const runtime = await theirRuntime();
    const other = join(root, "other");
    mkdirSync(other);
    const client = newClient();
    const switched = withWorkspaceSwitch({
      initial: await guest(client),
      open: (to) => guest(client, to),
      released: () => Promise.resolve(),
    });
    expect(await switched.control.changeDirectory?.(other)).toMatchObject({
      ok: true,
      workspace: other,
    });
    await switched.close();
    expect(await runtime.leaves()).toBe(false);
  });

  it("asks about and stops only its own work when it quits", async () => {
    const runtime = await theirRuntime();
    const release = runtime.hold();
    const theirs = newClient();
    const owner = await runtime.window(theirs);
    const session = owner.sessionId ?? "";
    const window = await guest(newClient());
    expect(await window.control.newSession?.()).toMatchObject({ ok: true });
    expect(await owner.control.send("their task")).toMatchObject({ ok: true });
    await eventually(() => expect(runtime.requests).toHaveLength(1));

    expect((await window.exit.state()).active).toBe(false);
    expect(await window.control.send("guest task")).toMatchObject({ ok: true });
    expect((await window.exit.state()).active).toBe(true);
    expect(await window.detach()).toMatchObject({ ok: false });
    await window.exit.quit("stop");
    await eventually(async () => expect((await window.exit.state()).active).toBe(false));
    await window.close();

    release();
    await eventually(() => expect(textsOf(theirs, session)).toContain("answer 1"));
    expect(await runtime.leaves()).toBe(false);
  });

  it("leaves the run of the session it shows to the person who started it", async () => {
    const runtime = await theirRuntime();
    const theirs = newClient();
    const owner = await runtime.window(theirs);
    const session = owner.sessionId ?? "";
    const release = runtime.hold();
    expect(await owner.control.send("their task")).toMatchObject({ ok: true });
    await eventually(() => expect(runtime.requests).toHaveLength(1));
    const window = await guest(newClient());
    expect(window.sessionId).toBe(session);
    expect((await window.exit.state()).active).toBe(false);

    // What the guest queued behind it goes, and only that.
    expect(await window.control.send("guest one")).toMatchObject({ ok: true });
    expect(await window.control.send("guest two")).toMatchObject({ ok: true });
    await eventually(async () => expect((await window.exit.state()).active).toBe(true));
    await window.exit.quit("stop");
    expect((await window.exit.state()).active).toBe(false);
    await window.close();
    release();
    await eventually(() => expect(textsOf(theirs, session)).toContain("answer 1"));
    expect(runtime.requests).toHaveLength(1);
  });

  it("says in the transcript what /restart and quitting do, and starts again with --connect", async () => {
    await theirRuntime();
    const notices: string[] = [];
    const client = newClient();
    await guest(client, workspace, notices);
    expect(notices.join("\n")).toMatch(
      /never stops or replaces it: \/restart starts only this window/u,
    );

    const request: { argv?: readonly string[] } = {};
    const args = { ...connectTo(state), overrides: [] };
    restartAction(args, workspace, client, request, () => undefined).run();
    expect(request.argv?.slice(0, 2)).toEqual(["--connect", state]);
    expect(request.argv).not.toContain("--state-directory");
  });
});

const sentence = (folder: string, held: string) =>
  `SyPi cannot work in ${folder} because that folder holds its own data (${held}); go into a project folder and start it there`;

describe("a folder that holds SyPi's own data", () => {
  it("is refused in one sentence before a runtime is started", async () => {
    const own = join(root, "mine", "state");
    const args: Arguments = { ...connectTo(own), stateDirectory: undefined, connectOnly: false };
    await expect(
      connectRuntimeFor(args, root, newClient(), 250, ACCESS, EXTENSIONS, () => ""),
    ).rejects.toThrow(sentence(root, own));
    expect(readdirSync(own)).toEqual([]);
  });

  it("is refused with the same sentence by a runtime that already runs", async () => {
    await theirRuntime();
    await expect(guest(newClient(), root)).rejects.toThrow(sentence(root, state));
  });
});
