import { chmodSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "./harness.ts";
import { open, print, privateWindow, type Runtime } from "./launch-fixture.ts";

const PACK = { includeFiles: false, maxBytes: 1_000_000 };
const LEFT = "Private sessions left over in this folder: ";
type Window = Awaited<ReturnType<typeof open>>;

afterEach(() => void vi.useRealTimers());

const marks = async (window: Window) =>
  Object.fromEntries((await window.listed()).map((row) => [row.id, row.private === true]));

/** The id of the profile first in the list, and of a second one made from it. */
async function secondProfile(window: Window) {
  const { editor } = window.session.admin;
  const listing = await editor.list();
  if (!listing.ok) throw new Error(listing.reason);
  const first = listing.profiles[0]?.id ?? "";
  const made = await editor.copy(first, "Second");
  if (!made.ok) throw new Error(made.reason);
  return { first, second: made.profile.id };
}

async function restarted(runtime: Runtime): Promise<Runtime> {
  await runtime.die();
  return start({ root: runtime.root });
}

describe("a session a private window imports", () => {
  it.each([{ fails: false }, { fails: true }])(
    "is marked private from the start (import fails half-way: $fails)",
    async ({ fails }) => {
      const runtime = await start();
      const ordinary = (await print(runtime)).sessionId;
      const hidden = await privateWindow(runtime);
      const file = join(runtime.root, "one.sypi");
      const pack = hidden.control.library?.pack;
      expect(await pack?.pack(ordinary, file, PACK)).toMatchObject({ ok: true });
      const views = join(runtime.stateDirectory, "session-views");
      if (fails) chmodSync(views, 0o500);
      try {
        expect(await pack?.unpack(file, PACK)).toMatchObject({ ok: !fails });
      } finally {
        chmodSync(views, 0o700);
      }
      const { [ordinary]: source, ...copies } = await marks(hidden);
      expect(source).toBe(false);
      expect(Object.values(copies)).toEqual([true]);
      await hidden.close();
    },
  );
});

it("a private session that has the id of its profile stays private after a runtime restart", async () => {
  const before = await start();
  const hidden = await privateWindow(before);
  const { first, second: profile } = await secondProfile(hidden);
  // The session a profile no one has used opens in carries the profile's id.
  await hidden.control.library?.resume?.({ id: profile, title: null });
  expect(hidden.id()).toBe(profile);
  await hidden.ask("a secret");
  expect(await marks(hidden)).toEqual({ [profile]: true });
  await hidden.close();
  // The folder goes on under the other profile, so the next runtime starts without this session.
  const plain = await open(before);
  expect(await plain.session.admin.editor.activate(first)).toMatchObject({ ok: true });
  await plain.close();
  const runtime = await restarted(before);
  const window = await open(runtime);
  const { editor } = window.session.admin;
  expect(await editor.open(profile)).toMatchObject({ ok: true });
  expect(await editor.activate(profile)).toMatchObject({ ok: true });
  expect(window.id()).not.toBe(profile);
  await window.ask("an ordinary question");
  expect(await marks(window)).toEqual({ [profile]: true, [window.id()]: false });
  await window.close();
});

describe("deleting", () => {
  it("takes the last ordinary session of a folder no window has open", async () => {
    const runtime = await start();
    const ordinary = (await print(runtime)).sessionId;
    const hidden = await privateWindow(runtime);
    expect(await hidden.control.library?.remove?.({ id: ordinary })).toMatchObject({ ok: true });
    // The next window of the folder is not put in it.
    const window = await open(runtime);
    expect([ordinary, hidden.id()]).not.toContain(window.id());
    await window.ask("an ordinary question");
    expect(await marks(window)).toEqual({ [window.id()]: false });
    await window.close();
    await hidden.close();
  });

  it("refuses a session that another window has open", async () => {
    const runtime = await start();
    const ordinary = (await print(runtime)).sessionId;
    const window = await open(runtime);
    expect(window.id()).toBe(ordinary);
    const hidden = await privateWindow(runtime);
    expect(await hidden.control.library?.remove?.({ id: ordinary })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("open in another window"),
    });
    await window.close();
    await hidden.close();
  });
});

it("a private session of a window that may only have lost its connection is not counted as left over", async () => {
  const runtime = await start();
  await (await privateWindow(runtime, "a secret")).close();
  const soon = await open(runtime);
  expect(await soon.launch()).not.toContain(LEFT);
  await soon.close(); // the runtime has seen the private one go
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
  const later = await open(runtime);
  expect(await later.launch()).toContain(`${LEFT}1.`);
  await later.close();
});
