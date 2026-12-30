import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { restartAction } from "../../../../apps/sypi/src/features/quit/restart.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import type { Arguments, ToolAccess } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import { connectRuntimeFor, runtimeFolders } from "../../../../apps/sypi/src/runtime/open.ts";
import { runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { followThemeFolder } from "../../../../apps/sypi/src/theme/live.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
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

/** Every path below the folder, with the content of what is not the runtime's own database. */
function listing(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const digest =
        entry.isFile() && !entry.name.includes(".sqlite")
          ? ` ${createHash("sha256").update(readFileSync(path)).digest("hex")}`
          : "";
      return `${path.slice(folder.length)}${digest}`;
    })
    .toSorted();
}

describe("a window on someone else's runtime (--connect)", () => {
  it("leaves the runtime's state folder as it found it and keeps its quit choice in its own home", async () => {
    await theirRuntime();
    writeFileSync(join(state, "startup-notices"), "their notice\n", { mode: 0o600 });
    writeFileSync(join(state, "user-themes.json"), '{"directory":"/their/themes"}');
    const before = listing(state);
    const session = await guest(newClient());
    await session.exit.remember("stop");
    expect((await session.exit.state()).choice).toBe("stop");
    await session.exit.quit("stop");
    expect(await session.detach()).toEqual({ ok: true });
    expect(listing(state)).toEqual(before);
    // Remembered for the next window of this person.
    expect((await (await guest(newClient())).exit.state()).choice).toBe("stop");
  });

  it("does not publish its theme folder there, at launch or when the setting changes", async () => {
    await theirRuntime();
    const before = listing(state);
    const { own } = await runtimeFolders(connectTo(state), workspace);
    const config = createStore(testConfig());
    const themes = followThemeFolder({
      initial: buildCatalog(builtinThemes()),
      config,
      stateDirectory: own,
    });
    cleanup.push(() => themes.stop());
    config.set((now) => ({ ...now, theme: { ...now.theme, directory: join(root, "other") } }));
    expect(listing(state)).toEqual(before);
    // This client's own runtime still learns the folder.
    const mine = await runtimeFolders(
      { ...connectTo(join(root, "own")), connectOnly: false },
      workspace,
    );
    expect(mine).toEqual({ state: join(root, "own"), own: join(root, "own") });
  });

  it("creates nothing at a wrong path and says that no runtime listens there", async () => {
    const wrong = join(root, "nosuch");
    for (const open of [
      () => runtimeFolders(connectTo(wrong), workspace),
      () =>
        connectRuntimeFor(
          connectTo(wrong),
          workspace,
          newClient(),
          250,
          ACCESS,
          EXTENSIONS,
          () => "",
        ),
    ])
      await expect(open()).rejects.toThrow(`no SyPi runtime is listening at ${wrong}`);
    expect(existsSync(wrong)).toBe(false);
  });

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

  it("takes its queued messages with it, so the runtime is free for its owner", async () => {
    const runtime = await theirRuntime();
    runtime.hold();
    const owner = await runtime.window(newClient());
    const window = await guest(newClient());
    expect(await window.control.newSession?.()).toMatchObject({ ok: true });
    expect(await window.control.send("guest one")).toMatchObject({ ok: true });
    await eventually(() => expect(runtime.requests).toHaveLength(1));
    expect(await window.control.send("guest two")).toMatchObject({ ok: true });
    await window.exit.quit("stop");
    await window.close();
    await eventually(async () => expect((await owner.exit.state()).active).toBe(false));
    expect(runtime.requests).toHaveLength(1);
  });

  it("lets a message someone else queued behind its run go on when it stops that run", async () => {
    const runtime = await theirRuntime();
    const release = runtime.hold();
    const theirs = newClient();
    const owner = await runtime.window(theirs);
    const window = await guest(newClient());
    expect(await window.control.send("guest task")).toMatchObject({ ok: true });
    await eventually(() => expect(runtime.requests).toHaveLength(1));
    expect(await owner.control.send("their task")).toMatchObject({ ok: true });
    await window.exit.quit("stop");
    await window.close();
    release();
    await eventually(() => expect(textsOf(theirs, owner.sessionId ?? "")).toContain("answer 2"));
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

  it("keeps its settings from ruling the runtime, and tells it only that its own sessions are private", async () => {
    const runtime = await theirRuntime();
    const theirs = newClient();
    const owner = await runtime.window(theirs);
    const window = await guest(newClient());
    const base = testConfig();
    const told = await window.setPolicy(
      runtimePolicy({
        ...base,
        privacy: { ...base.privacy, private: true },
        redaction: { ...base.redaction, transcript: true, patterns: ["answer"] },
      }),
    );
    expect(told).toEqual({ ok: true });
    expect(await owner.control.send("their task")).toMatchObject({ ok: true });
    const id = owner.sessionId ?? "";
    await eventually(() => expect(textsOf(theirs, id)).toContain("answer 1"));
    // Its runtime masks what is read by its owner's rules alone.
    expect(await owner.control.readAddress?.(`@session/${id}`)).toMatchObject({
      text: expect.stringContaining("answer 1"),
    });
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
    await expect(runtimeFolders(args, root)).rejects.toThrow(sentence(root, own));
    await expect(
      connectRuntimeFor(args, root, newClient(), 250, ACCESS, EXTENSIONS, () => ""),
    ).rejects.toThrow(sentence(root, own));
    expect(readdirSync(own)).toEqual([]);
  });

  it("is refused before anything is drawn when someone else's runtime keeps its state there", async () => {
    await theirRuntime();
    await expect(runtimeFolders(connectTo(state), root)).rejects.toThrow(sentence(root, state));
    expect(await runtimeFolders(connectTo(state), workspace)).toEqual({ state });
  });

  it("is left to the runtime behind a relay, whose paths are another machine's", async () => {
    const relay = join(root, "relay");
    mkdirSync(relay);
    const server = createServer();
    await new Promise<void>((done) => server.listen(join(relay, "runtime.sock"), done));
    cleanup.push(() => new Promise<void>((done) => server.close(() => done())));
    expect(await runtimeFolders(connectTo(relay), root)).toEqual({ state: relay });
  });

  it("is refused with the same sentence by a runtime that already runs", async () => {
    await theirRuntime();
    await expect(guest(newClient(), root)).rejects.toThrow(sentence(root, state));
  });
});
