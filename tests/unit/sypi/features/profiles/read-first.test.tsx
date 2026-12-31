import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inMemoryGrants } from "../../../../../apps/sypi/src/runtime/grants.ts";
import { eventually } from "../../../../helpers/eventually.ts";
import { SMALL, unseenWhenGranted, words } from "../../ui/reading.ts";
import { OFFER } from "../onboarding/harness.tsx";
import { type Mounted, openPage } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

const scratch: string[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => {
  vi.useRealTimers();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const seed = (home: string): void =>
  writeFileSync(
    join(home, "config", "settings.toml"),
    "[progress]\nreduceMotion = true\n[ask]\npermissionGuardMillis = 1000\n",
  );

const until = (m: Mounted, text: RegExp): Promise<void> =>
  eventually(async () => {
    await m.settle();
    expect(m.frame()).toMatch(text);
  });

/** What was made or allowed, and the way to its sheet with `text` in it. */
interface Surface {
  readonly name: string;
  readonly open: (
    text: string,
    size: { readonly columns: number; readonly rows: number },
  ) => Promise<{ readonly m: Mounted; readonly done: () => number }>;
}

/** A project whose `.cursorrules` say `text`. */
function project(text: string): { home: string; project: string } {
  const base = mkdtempSync(join(tmpdir(), "sypi-read-first-"));
  scratch.push(base);
  const roots = { home: join(base, "home"), project: join(base, "project") };
  mkdirSync(roots.home);
  mkdirSync(roots.project);
  writeFileSync(join(roots.project, ".cursorrules"), text);
  return roots;
}

const SURFACES: readonly Surface[] = [
  {
    name: "a starter's offer",
    open: async (text, size) => {
      const grants = inMemoryGrants({
        profile: "main",
        offer: (id, starter) => ({ ...OFFER(id, starter), risk: text }),
      });
      const confirm = vi.spyOn(grants, "confirm");
      const m = await mountProfiles(Object.assign(testAdmin(), { grants }), { ...size, seed });
      await openPage(m);
      await m.keys("n");
      await m.keys("Careful");
      await m.keys("{ArrowDown}");
      await m.keys("{Enter}");
      return { m, done: () => confirm.mock.calls.length };
    },
  },
  {
    name: "an import from a file",
    open: async (text, size) => {
      const admin = testAdmin();
      const m = await mountProfiles(admin, { ...size, seed });
      await openPage(m);
      await m.keys("i");
      await m.keys(join(project(text).project, ".cursorrules"));
      await m.keys("{Enter}");
      return { m, done: () => admin.transfer.imported.length };
    },
  },
  {
    name: "an import from other tools",
    open: async (text, size) => {
      const admin = testAdmin({ roots: project(text) });
      const m = await mountProfiles(admin, { ...size, seed });
      await openPage(m);
      await m.keys("o");
      await m.keys("{Enter}");
      await until(m, /Found in other tools|Everything from/u);
      // The project's folder, then the file in it.
      await m.keys("{ArrowDown}{ArrowDown} ");
      await m.keys("{Enter}");
      return { m, done: () => admin.transfer.imported.length };
    },
  },
];

describe.each(SURFACES)("$name", ({ open }) => {
  it.each(SMALL)(
    "goes through only once every word was shown, at %i x %i",
    async (columns, rows) => {
      const all = words(200);
      // The page's own rows need a larger window to be found; the sheet is read in this one.
      const { m, done } = await open(all.join(" "), { columns: 100, rows: 30 });
      await m.view.user.resize(columns, rows);
      await until(m, /Show rest/u);
      expect(done()).toBe(0);
      expect(await unseenWhenGranted(m, all, () => done() > 0)).toEqual([]);
      expect(done()).toBe(1);
    },
  );

  it("goes through at one press where all of it fits", async () => {
    const { m, done } = await open("Be brief.", { columns: 100, rows: 30 });
    await until(m, /Confirm import|Allow/u);
    expect(done()).toBe(0);
    await m.keys("{Enter}");
    await eventually(() => expect(done()).toBe(1));
  });
});
