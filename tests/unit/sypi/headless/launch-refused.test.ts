import { describe, expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { start } from "./harness.ts";
import { open, print, privateWindow, type Runtime } from "./launch-fixture.ts";

// Another window's run is what the runtime refuses a switch for.

/** An ordinary window whose run does not end by itself. */
async function busyWindow(runtime: Runtime) {
  const window = await open(runtime);
  await window.control.newSession?.();
  const before = runtime.bodies.length;
  expect(await window.control.send("hang forever")).toMatchObject({ ok: true });
  await eventually(() => expect(runtime.bodies).toHaveLength(before + 1));
  return {
    id: window.id(),
    async end() {
      await window.control.stop();
      await eventually(async () => expect((await window.session.exit.state()).active).toBe(false));
      await window.close();
    },
  };
}

const draftOf = (window: Awaited<ReturnType<typeof open>>) =>
  window.client.get().ui[window.client.get().activeSessionId ?? ""]?.draft ?? "";
const KEPT = "the launch prompt was not sent, it is in the message box";

describe("a launch prompt while another window's run goes on", () => {
  it("goes to a new session", async () => {
    const runtime = await start();
    const busy = await busyWindow(runtime);
    const window = await open(runtime);
    const said = await window.launch(["fix", "it"]);
    expect(said).not.toContain(KEPT);
    expect(window.id()).not.toBe(busy.id);
    await busy.end();
    await eventually(() => expect(runtime.bodies.at(-1)).toContain("fix it"));
    expect(runtime.bodies.at(-1)).not.toContain("hang forever");
    await window.close();
  });

  it.each([{ flags: [] }, { flags: ["--private"] }])(
    "goes to a new session of a profile never used before ($flags)",
    async ({ flags }) => {
      const runtime = await start();
      const busy = await busyWindow(runtime);
      const window = await open(runtime, ...flags);
      const { editor } = window.session.admin;
      const listing = await editor.list();
      const first = listing.ok ? (listing.profiles[0]?.id ?? "") : "";
      expect(await editor.copy(first, "Second")).toMatchObject({ ok: true });
      expect(await window.launch(["--profile", "Second", "fix", "it"])).not.toContain(KEPT);
      expect(window.session.status.profile).toBe("Second");
      await busy.end();
      await eventually(() => expect(runtime.bodies.at(-1)).toContain("fix it"));
      await window.close();
    },
  );

  it("a run without the screen starts under a profile never used before", async () => {
    const runtime = await start();
    const window = await open(runtime);
    const { editor } = window.session.admin;
    const listing = await editor.list();
    const first = listing.ok ? (listing.profiles[0]?.id ?? "") : "";
    expect(await editor.copy(first, "Second")).toMatchObject({ ok: true });
    await window.close();
    expect(await print(runtime, "--profile", "Second")).toMatchObject({ exit: 0, error: null });
    await expect(print(runtime, "--profile", "Third")).resolves.toMatchObject({
      error: expect.stringContaining('no profile "Third"') as string,
    });
  });

  it.each([{ flags: [] }, { flags: ["--private"] }])(
    "waits in the message box when the fork it is for is refused ($flags)",
    async ({ flags }) => {
      const runtime = await start();
      const source = (await print(runtime)).sessionId;
      const busy = await busyWindow(runtime);
      const window = await open(runtime, "--fork", source, ...flags);
      window.client.setDraft(window.id(), "typed meanwhile");
      const said = await window.launch(["--fork", source, "a", "secret"]);
      expect(said).toContain("--fork: ");
      expect(said).toContain(KEPT);
      expect(draftOf(window)).toContain("a secret");
      await busy.end();
      expect((await window.listed()).find((row) => row.id === source)?.messages).toBe(2);
      expect(runtime.bodies.join("\n")).not.toContain("a secret");
      await window.close();
    },
  );
});

describe("a private run", () => {
  it.each(["itself", "another window"])(
    "whose profile %s deletes goes on in a private session of its own",
    async (who) => {
      const runtime = await start();
      const hidden = await privateWindow(runtime);
      const other = await open(runtime);
      const { editor } = other.session.admin;
      const listing = await editor.list();
      if (!listing.ok) throw new Error(listing.reason);
      const made = await editor.copy(listing.profiles[0]?.id ?? "", "Doomed");
      if (!made.ok) throw new Error(made.reason);
      const doomed = made.profile.id;
      expect(await hidden.session.admin.editor.activate(doomed)).toMatchObject({ ok: true });
      expect(await other.session.admin.editor.activate(doomed)).toMatchObject({ ok: true });
      await hidden.ask("an earlier secret");
      const before = hidden.id();
      const by = who === "itself" ? hidden.session.admin.editor : editor;
      expect(await by.remove(doomed)).toMatchObject({ ok: true });
      await eventually(() => {
        expect(hidden.id()).not.toBe(before);
        expect(hidden.client.get().activeSessionId).toBe(hidden.id());
        expect(hidden.erases(hidden.id())).toBe(true);
      });
      expect(hidden.id()).not.toBe(other.id());
      expect(hidden.erases(other.id())).toBe(false);
      expect(await hidden.erase()).toMatchObject({ kept: false });
      expect(await hidden.listed()).toEqual([]);
      await hidden.close();
      await other.close();
    },
  );

  it("--fork is erased when it ends", async () => {
    const runtime = await start();
    const source = (await print(runtime)).sessionId;
    const window = await open(runtime, "--private", "--fork", source);
    await window.launch(["--fork", source]);
    expect(window.id()).not.toBe(source);
    await window.ask("a secret");
    expect(await window.erase()).toMatchObject({ kept: false });
    expect((await window.listed()).map((row) => row.id)).toEqual([source]);
    await window.close();
  });

  it("is erased while another window's run goes on", async () => {
    const runtime = await start();
    const hidden = await privateWindow(runtime, "a secret");
    const busy = await busyWindow(runtime);
    expect(await hidden.erase()).toMatchObject({ kept: false });
    expect((await hidden.listed()).map((row) => row.id)).not.toContain(hidden.id());
    await busy.end();
    expect((await hidden.listed()).map((row) => row.id)).toEqual([busy.id]);
    await hidden.close();
  });

  it("is kept, and says so, while its own run goes on", async () => {
    const runtime = await start();
    const hidden = await privateWindow(runtime);
    expect(await hidden.control.send("hang forever")).toMatchObject({ ok: true });
    await eventually(() => expect(runtime.bodies).toHaveLength(1));
    expect(await hidden.erase()).toEqual({
      kept: true,
      message: expect.stringContaining("private session kept: it still has"),
    });
    await hidden.control.stop();
    await hidden.close();
  });

  it("gets a session of its own under another profile, and erases that one too", async () => {
    const runtime = await start();
    const plain = await open(runtime);
    const { editor } = plain.session.admin;
    const listing = await editor.list();
    if (!listing.ok) throw new Error(listing.reason);
    const first = listing.profiles[0]?.id ?? "";
    const made = await editor.copy(first, "Second");
    if (!made.ok) throw new Error(made.reason);
    expect(await editor.activate(made.profile.id)).toMatchObject({ ok: true });
    await plain.ask("an ordinary question");
    const ordinary = plain.id();
    expect(await editor.activate(first)).toMatchObject({ ok: true });

    const hidden = await privateWindow(runtime, "a secret");
    const mine = hidden.id();
    expect(await hidden.session.admin.editor.activate(made.profile.id)).toMatchObject({ ok: true });
    expect([ordinary, mine]).not.toContain(hidden.id());
    expect(hidden.client.get().activeSessionId).toBe(hidden.id());
    await hidden.ask("another secret");
    expect((await hidden.listed()).map(({ id, private: mark }) => [id, mark])).toEqual([
      [hidden.id(), true],
      [mine, true],
      [ordinary, undefined],
    ]);
    expect(await hidden.erase()).toMatchObject({ kept: false });
    expect((await hidden.listed()).map((row) => row.id)).toEqual([ordinary]);
    await hidden.close();
    await plain.close();
  });

  it("says what was sent is erased when its session was deleted before the end", async () => {
    const runtime = await start();
    const hidden = await privateWindow(runtime, "a secret");
    const first = hidden.id();
    await hidden.control.newSession?.();
    expect(await hidden.control.library?.remove?.({ id: first })).toMatchObject({ ok: true });
    expect(await hidden.erase()).toMatchObject({
      kept: false,
      message: expect.stringContaining("its messages are deleted"),
    });
    await hidden.close();
  });
});
