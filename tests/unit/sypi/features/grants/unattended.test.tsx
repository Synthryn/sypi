import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  inMemoryGrants,
  type GrantRecord,
  type InMemoryGrants,
} from "../../../../../apps/sypi/src/runtime/grants.ts";
import { GRANTS_OPEN, grantsFeature } from "../../../../../apps/sypi/src/features/grants/index.tsx";
import { GUARDED, pause, SMALL, unseenWhenGranted, words } from "../../ui/reading.ts";
import { cellAt, mountFeature } from "../testing.tsx";
import { toolSwitches } from "./switches.ts";

let unmount: (() => Promise<void>) | undefined;
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.useRealTimers();
});

const command = (
  id: string,
  selector: Pick<Extract<GrantRecord["selector"], { family: "command" }>, "mode"> & {
    readonly executable?: string;
    readonly argv?: unknown;
  },
): GrantRecord => ({
  schemaVersion: 1,
  profileId: "main",
  id,
  family: "command",
  scope: { kind: "all-workspaces" },
  status: "active",
  revision: 1,
  createdByConsentId: "consent",
  createdAt: "2026-10-22",
  selector: {
    family: "command",
    executable: "/usr/bin/git",
    cwd: { kind: "exact", path: "." },
    environmentDigest: "d",
    ...selector,
  } as GrantRecord["selector"],
});

async function mount(source: InMemoryGrants, columns: number, rows: number, packages = "") {
  const t = await mountFeature(
    grantsFeature({ source, tools: toolSwitches().tools }),
    ["palette"],
    {
      settings: { ...GUARDED, grants: { unattendedDefaultPackages: packages } },
      columns,
      rows,
    },
  );
  unmount = () => t.view.unmount();
  await t.actions.run(GRANTS_OPEN);
  await t.settle();
  await pause();
  return t;
}

const allowed = async (source: InMemoryGrants) => {
  const read = await source.unattended("main");
  if (!read.ok) throw new Error(read.reason);
  return read.value;
};

/** Shift+Tab from the first control of the page to its last; the first press may only show the focus. */
const toTheEnd = async (t: Awaited<ReturnType<typeof mount>>): Promise<void> => {
  const first = t.focused();
  for (let press = 0; press < 2 && isDeepStrictEqual(t.focused(), first); press++)
    await t.view.user.keyboard("{Shift>}{Tab}{/Shift}");
};

/** Wheels the page down until `text` and the rows under it are on screen. */
const scrollTo = async (t: Awaited<ReturnType<typeof mount>>, text: string): Promise<void> => {
  for (let notch = 0; notch < 60; notch++) {
    const lines = t.view.frame().split("\n");
    const at = lines.findLastIndex((line) => line.includes(text));
    if (at !== -1 && at < lines.length - 3) return pause();
    await t.view.user.scroll(cellAt(50, 15), 1);
    await t.settle();
  }
  throw new Error(`no ${text}:\n${t.view.frame()}`);
};

describe("what a scheduled run may do alone", () => {
  it.each(SMALL)(
    "allows a command only once all of its arguments were shown, at %i x %i",
    async (columns, rows) => {
      const all = words(200);
      const source = inMemoryGrants({
        profile: "main",
        grants: [command("g1", { mode: "exact", argv: all })],
      });
      await source.setUnattended("main", { mode: "pre-approved", grantIds: [] });
      const t = await mount(source, columns, rows);
      await toTheEnd(t);
      let done = false;
      const set = vi.spyOn(source, "setUnattended").mockImplementation(async (_, value) => {
        done = true;
        return Promise.resolve({ ok: true, value });
      });
      expect(await unseenWhenGranted(t, all, () => done)).toEqual([]);
      expect(set.mock.calls.at(-1)?.[1].grantIds).toEqual(["g1"]);
    },
  );

  it.each(SMALL)(
    "turns pre-approved on only once everything it puts in force was shown, at %i x %i",
    async (columns, rows) => {
      const all = words(160);
      const packages = all.slice(150).map((word) => `registry.example/${word}/runner`);
      const source = inMemoryGrants({
        profile: "main",
        grants: [command("g1", { mode: "exact", argv: all.slice(0, 150) })],
      });
      await source.setUnattended("main", { mode: "read-only", grantIds: ["g1"] });
      const t = await mount(source, columns, rows, packages.join(", "));
      let done = false;
      vi.spyOn(source, "setUnattended").mockImplementation(async (_, value) => {
        done = value.mode === "pre-approved";
        return Promise.resolve({ ok: true, value });
      });
      await toTheEnd(t);
      await t.view.user.keyboard("{ArrowRight}");
      expect(await unseenWhenGranted(t, [...all, "Warning:", "once."], () => done)).toEqual([]);
    },
  );

  it("takes one press each where all of it fits", async () => {
    const source = inMemoryGrants({
      profile: "main",
      grants: [
        command("g1", { mode: "exact", argv: ["push", "origin main"] }),
        command("g2", {
          executable: "/usr/bin/tig",
          mode: "positions",
          argv: [
            { kind: "literal", value: "log" },
            { kind: "enum", values: ["--stat", "--patch"] },
            { kind: "workspace-path", pattern: { kind: "glob", path: "src/**" } },
          ],
        }),
      ],
    });
    const t = await mount(source, 100, 30);
    await scrollTo(t, "Pre-approved");
    await t.view.user.press(t.view.getByRole("radio", { name: /^Pre-approved$/u }));
    await t.settle();
    await pause();
    expect(await allowed(source)).toMatchObject({ mode: "pre-approved", grantIds: [] });
    await scrollTo(t, "Allow git in scheduled runs");
    await pause();
    expect(t.view.frame()).toContain("these exact arguments: push 'origin main'");
    await t.view.user.press(t.view.getByRole("button", { name: /^Allow git in scheduled runs$/u }));
    await t.settle();
    expect(await allowed(source)).toMatchObject({ grantIds: ["g1"] });
    await t.view.user.press(t.view.getByRole("button", { name: /^Stop allowing git$/u }));
    await t.settle();
    expect(await allowed(source)).toMatchObject({ grantIds: [] });
    await scrollTo(t, "matching a pattern: log <--stat|--patch> <src/**>");
  });

  it("names a package whole, with where it comes from", async () => {
    const source = inMemoryGrants({ profile: "main" });
    await source.setUnattended("main", { mode: "pre-approved", grantIds: [] });
    const t = await mount(source, 100, 60, "registry.example/acme/runner");
    expect(t.view.frame()).toContain("registry.example/acme/runner");
  });

  it("writes out characters that would not show", async () => {
    const source = inMemoryGrants({
      profile: "main",
      grants: [command("g1", { executable: "/usr/bin/git\u200B", mode: "exact", argv: ["push"] })],
    });
    await source.setUnattended("main", { mode: "pre-approved", grantIds: [] });
    const t = await mount(source, 100, 60, "registry.example/ac\u200Bme/runner");
    expect(t.view.frame()).toContain("/usr/bin/git⟨U+200B⟩");
    expect(t.view.frame()).toContain("registry.example/ac⟨U+200B⟩me/runner");
  });
});
