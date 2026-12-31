import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  historyScope,
  sessionIdentity,
} from "../../../../packages/runtime/src/service/application/session-state.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { pendingSession } from "../../../../apps/sypi/src/runtime/pending.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { start } from "./harness.ts";
import { open, print, privateWindow, type Runtime } from "./launch-fixture.ts";

const NONE = "no earlier session in this workspace to continue";
const ways = [
  { how: "a plain start", line: [], resumeLast: false, says: () => "" },
  { how: "launch.resumeLast", line: [], resumeLast: true, says: () => "" },
  {
    how: "--continue",
    line: ["--continue"],
    resumeLast: false,
    says: (left: string) => `${NONE}${left}`,
  },
];
const PACK = { includeFiles: false, maxBytes: 1_000_000 };

/** The runtime ends and another starts on what it saved. */
async function restarted(runtime: Runtime): Promise<Runtime> {
  await runtime.die();
  return start({ root: runtime.root });
}

describe.each(ways)("$how", ({ line, resumeLast, says }) => {
  it("never shows a private session of another window, which can still erase it", async () => {
    const runtime = await start();
    const ordinary = await print(runtime);
    const hidden = await privateWindow(runtime, "a secret");
    const second = await open(runtime);
    expect(second.id()).not.toBe(hidden.id());
    // The private window closes before the second one has finished starting.
    expect(await hidden.erase()).toMatchObject({ kept: false });
    expect(await second.launch(line, resumeLast)).not.toContain("private");
    expect(second.id()).toBe(ordinary.sessionId);
    expect(JSON.stringify(second.client.get().entities)).not.toContain("a secret");
    await second.close();
    await hidden.close();
  });

  it("starts apart from a private session that is the only one and still at work", async () => {
    const runtime = await start();
    const hidden = await privateWindow(runtime);
    expect(await hidden.control.send("hang forever")).toMatchObject({ ok: true });
    await eventually(() => expect(runtime.bodies).toHaveLength(1));
    const second = await open(runtime);
    const said = await second.launch(line, resumeLast);
    expect(said).toContain(says("; private sessions are left out"));
    expect(second.id()).not.toBe(hidden.id());
    await hidden.control.stop();
    await second.close();
    await hidden.close();
  });

  it("starts apart from a private window that has sent nothing yet", async () => {
    const runtime = await start();
    const hidden = await privateWindow(runtime);
    const second = await open(runtime);
    expect(await second.launch(line, resumeLast)).toContain(says(""));
    expect(second.id()).not.toBe(hidden.id());
    await second.ask("an ordinary question");
    await hidden.ask("a secret");
    expect(await hidden.erase()).toMatchObject({ kept: false });
    expect((await second.listed()).map(({ id, messages }) => [id, messages])).toEqual([
      [second.id(), 2],
    ]);
    await second.close();
    await hidden.close();
  });

  it("passes over a private session left behind by a crash", async () => {
    const before = await start();
    const ordinary = await print(before);
    const hidden = await privateWindow(before, "a secret");
    await hidden.close(); // without erasing, as a killed window
    const runtime = await restarted(before);
    const window = await open(runtime);
    await window.launch(line, resumeLast);
    expect(window.id()).toBe(ordinary.sessionId);
    await window.close();
  });

  it.each([{ restart: false }, { restart: true }])(
    "does not stay in an archived session (runtime restarted: $restart)",
    async ({ restart }) => {
      const before = await start();
      const ordinary = await print(before);
      const first = await open(before);
      const [row] = await first.listed();
      if (row === undefined) throw new Error("no saved session");
      expect(await first.control.library?.update(row, { archived: true })).toMatchObject({
        ok: true,
      });
      await first.close();
      const runtime = restart ? await restarted(before) : before;
      const window = await open(runtime);
      const said = await window.launch(line, resumeLast);
      expect(said).toContain(says("; archived sessions are left out"));
      expect(window.id()).not.toBe(ordinary.sessionId);
      await window.close();
    },
  );
});

describe("a private run", () => {
  it("--continue erases the session it started, never the one it continued", async () => {
    const runtime = await start();
    const ordinary = await print(runtime);
    const window = await open(runtime, "--private");
    await window.launch(["--continue"]);
    expect(window.id()).toBe(ordinary.sessionId);
    await window.ask("go on");
    expect(await window.erase()).toEqual({
      kept: true,
      message: `what you sent in session ${ordinary.sessionId} is kept: this private run did not start it`,
    });
    await window.close();

    const empty = await start();
    const unused = await privateWindow(empty);
    expect(await unused.erase()).toEqual({
      kept: false,
      message: "private session erased: nothing from it was recorded",
    });
    await unused.close();
    const alone = await open(empty, "--private");
    expect(await alone.launch(["--continue"])).toContain(NONE);
    await alone.ask("a secret");
    expect(await alone.erase()).toMatchObject({ kept: false });
    expect(await alone.listed()).toEqual([]);
    await alone.close();
  });

  it("does not mark the session it continues after the runtime restarted", async () => {
    const before = await start();
    const ordinary = await print(before);
    const runtime = await restarted(before);
    const window = await open(runtime, "--private");
    await window.launch([`--continue=${ordinary.sessionId}`]);
    await window.ask("go on");
    expect(await window.listed()).toMatchObject([{ id: ordinary.sessionId, messages: 4 }]);
    expect((await window.listed())[0]).not.toHaveProperty("private");
    await window.close();
  });

  it("stays in its session when the profile in use is selected again", async () => {
    const runtime = await start();
    await print(runtime);
    const hidden = await privateWindow(runtime, "a secret");
    const mine = hidden.id();
    const profileId = (await hidden.listed()).find((row) => row.id === mine)?.profileId ?? "";
    expect(await hidden.session.admin.editor.activate(profileId)).toMatchObject({ ok: true });
    expect(hidden.id()).toBe(mine);
    await hidden.close();
  });

  it("sends what is typed before the runtime attached in its own session", async () => {
    const runtime = await start();
    const ordinary = await print(runtime);
    const opening = open(runtime, "--private");
    const early = pendingSession(
      runtime.workspace,
      opening.then((window) => window.session),
    );
    expect(await early.session.control.send("a secret")).toMatchObject({ ok: true });
    const window = await opening;
    await window.launch();
    expect(await window.listed()).toMatchObject([
      { id: window.id(), private: true },
      { id: ordinary.sessionId, messages: 2 },
    ]);
    await window.close();
  });
});

describe("sypi --print --continue", () => {
  it("passes over a private session, and says so when there is no other", async () => {
    const runtime = await start();
    const hidden = await privateWindow(runtime, "a secret");
    expect(await print(runtime, "--continue")).toMatchObject({
      exit: 1,
      error: "no earlier session to continue; private sessions are left out",
    });
    const ordinary = await print(runtime);
    await hidden.ask("another secret");
    expect(await print(runtime, "--continue")).toMatchObject({
      exit: 0,
      sessionId: ordinary.sessionId,
    });
    await hidden.close();
  });

  it("names a newer imported session it leaves out, and takes none from an unknown folder", async () => {
    const runtime = await start();
    const ordinary = await print(runtime);
    const window = await open(runtime);
    const file = join(runtime.root, "one.sypi");
    expect(await window.control.library?.pack?.pack(ordinary.sessionId, file, PACK)).toMatchObject({
      ok: true,
    });
    expect(await window.control.library?.pack?.unpack(file, PACK)).toMatchObject({ ok: true });
    const imported = (await window.listed()).find((row) => row.workspace === undefined)?.id ?? "";
    const left = `a newer session with no recorded folder is left out; --continue=${imported} opens it`;
    expect(await window.launch(["--continue"])).toContain(left);
    expect(await print(runtime, "--continue")).toMatchObject({
      sessionId: ordinary.sessionId,
      err: expect.stringContaining(left),
    });
    await window.control.newSession?.();
    expect(await window.control.library?.remove?.({ id: ordinary.sessionId })).toMatchObject({
      ok: true,
    });
    expect(await print(runtime, "--continue")).toMatchObject({
      exit: 1,
      error: "no earlier session to continue; sessions with no recorded folder are left out",
    });
    await window.close();
  });

  it("does not mention a helper agent's session that is the newest", async () => {
    const before = await start();
    const ordinary = await print(before);
    await before.die();
    const { runtimeId, historyId } = historyScope(before.stateDirectory);
    const journal = await openJournal(join(before.stateDirectory, "journal.sqlite"));
    const [saved] = (
      await journal.pageSessionCatalog(
        { runtimeId, historyId, clientId: null },
        {
          title: "",
          profileId: null,
          recovery: null,
          view: "all",
          pinnedOnly: false,
          order: "recent",
        },
      )
    ).sessions;
    // As a helper's run is admitted: under its parent's profile, with no home of its own.
    const scope = {
      identity: sessionIdentity(before.stateDirectory, "helper"),
      clientId: "helper",
      submissionId: "task",
      profileId: saved?.profileId ?? "",
    };
    await journal.admit({ scope, payload: { text: "a task" } });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "a task" },
    });
    await journal.close();
    const runtime = await start({ root: before.root });
    const window = await open(runtime);
    expect((await window.listed())[0]).toMatchObject({ id: "helper", helper: true });
    expect(await window.launch(["--continue"])).not.toContain("left out");
    expect(window.id()).toBe(ordinary.sessionId);
    await window.close();
    const printed = await print(runtime, "--continue");
    expect(printed).toMatchObject({ exit: 0, sessionId: ordinary.sessionId });
    expect(printed.err).not.toContain("left out");
  });
});
