import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { restartAction } from "../../../../apps/sypi/src/features/quit/restart.ts";
import type { Arguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import { connectRuntimeFor, runtimeFolders } from "../../../../apps/sypi/src/runtime/open.ts";
import { runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { followThemeFolder } from "../../../../apps/sypi/src/theme/live.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import {
  ACCESS,
  cleanup,
  connectTo,
  EXTENSIONS,
  guest,
  newClient,
  root,
  state,
  theirRuntime,
  workspace,
} from "./connect-only-fixture.ts";
import { textsOf } from "./offline-runtime-fixture.ts";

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
    const told = await window.setPolicy({
      ...runtimePolicy({
        ...base,
        privacy: { ...base.privacy, private: true },
        redaction: { ...base.redaction, transcript: true, patterns: ["answer"] },
      }),
      modelRoles: { vision: { credentialReference: "mine", modelReference: "guest-model" } },
    });
    expect(told).toEqual({ ok: true });
    // Saving their profile there writes this window's whole draft of it.
    await eventually(async () => {
      await window.readback?.();
      expect(await window.pluginProfile?.save()).toEqual({ ok: true });
    });
    const saved = readdirSync(state, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));
    expect(saved.some((text) => text.includes("displayName"))).toBe(true);
    expect(saved.filter((text) => text.includes("guest-model"))).toEqual([]);
    expect(await owner.control.send("their task")).toMatchObject({ ok: true });
    const id = owner.sessionId ?? "";
    await eventually(() => expect(textsOf(theirs, id)).toContain("answer 1"));
    // Its runtime masks what is read by its owner's rules alone. The reply is on screen before it is saved.
    await eventually(async () =>
      expect(await owner.control.readAddress?.(`@session/${id}`)).toMatchObject({
        text: expect.stringContaining("answer 1"),
      }),
    );
  });

  it("says in the transcript what /restart and quitting do, and starts again with --connect", async () => {
    await theirRuntime();
    const notices: string[] = [];
    const client = newClient();
    const window = await guest(client, workspace, notices);
    expect(notices.join("\n")).toMatch(
      /never stops or replaces it: \/restart starts only this window/u,
    );

    const request: { argv?: readonly string[] } = {};
    const args = { ...connectTo(state), overrides: [] };
    restartAction(args, window, client, request, () => undefined).run();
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
