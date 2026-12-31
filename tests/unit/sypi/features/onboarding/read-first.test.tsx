import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inMemoryExtensions } from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryGrants } from "../../../../../apps/sypi/src/runtime/grants.ts";
import { inMemoryTransfer } from "../../../../../apps/sypi/src/runtime/profile-transfer.ts";
import { eventually } from "../../../../helpers/eventually.ts";
import { pause, SMALL, unseenWhenGranted, words } from "../../ui/reading.ts";
import {
  BUNDLES,
  freshRoot,
  mountOnboarding,
  OFFER,
  onboardingAdmin,
  pkg,
  type Mounted,
} from "./harness.tsx";

const scratch: string[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => {
  vi.useRealTimers();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const skill = (name: string, description: string): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\nHidden body.`;

const root = (steps: string): string =>
  freshRoot(`[onboarding]\nsteps = "${steps}"\n[ask]\npermissionGuardMillis = 1000\n`);

const until = (m: Mounted, text: RegExp): Promise<void> =>
  eventually(async () => {
    await m.settle();
    expect(m.frame()).toMatch(text);
  });

/** `m` whose Enter is `press`, for the step that has its own way to allow. */
const pressing = (m: Mounted, press: () => Promise<void>): Pick<Mounted, "view"> => ({
  view: { ...m.view, user: { ...m.view.user, keyboard: press } },
});

describe("bundles", () => {
  const open = async (all: readonly string[], columns: number, rows: number) => {
    const [bundle] = BUNDLES;
    if (bundle === undefined) throw new Error("no bundle");
    const base = inMemoryExtensions(
      {
        "catalog:alpha": {
          ...pkg("alpha"),
          permissions: { mode: "required", capabilities: ["presentation.publish"] },
          commands: [],
          files: all.slice(0, 40),
          machineUse: all.slice(40),
        },
      },
      [],
      [{ ...bundle, plugins: ["alpha"] }],
    );
    const install = vi.fn<typeof base.install>((token, options) => base.install(token, options));
    const m = await mountOnboarding(
      root("bundles,done"),
      undefined,
      onboardingAdmin(),
      { ...base, install },
      { columns, rows },
    );
    await until(m, /None/u);
    await m.keys("{ArrowDown} ");
    return { m, install };
  };

  it.each(SMALL)("install only once every word was shown, at %i x %i", async (columns, rows) => {
    const all = words(90);
    const { m, install } = await open(all, columns, rows);
    // Two quick Nexts: the first opens the review, the second must not answer it unread.
    await m.view.user.keyboard("{Enter}{Enter}");
    await until(m, /Show rest/u);
    expect(install).not.toHaveBeenCalled();
    const installed = (): boolean => install.mock.calls.length > 0;
    expect(await unseenWhenGranted(m, all, installed)).toEqual([]);
    await pause();
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("install at one press where all of it fits, and the flow goes on", async () => {
    const { m, install } = await open([], 100, 30);
    await m.keys("{Enter}");
    await until(m, /Install 1 plugin/u);
    await m.keys("{Enter}");
    await until(m, /Installed 1 of 1/u);
    expect(install).toHaveBeenCalledTimes(1);
  });
});

describe("a starter's permissions", () => {
  const open = async (all: readonly string[] | undefined, columns: number, rows: number) => {
    const grants = inMemoryGrants({
      profile: "default",
      offer: (id, starter) => ({
        ...OFFER(id, starter),
        ...(all === undefined
          ? {}
          : {
              selectors: all.map((word) => ({
                family: "command" as const,
                executable: `/usr/bin/${word}`,
                cwd: { kind: "exact" as const, path: "." },
                environmentDigest: "d",
                mode: "program-in-folder" as const,
              })),
            }),
      }),
    });
    const confirm = vi.spyOn(grants, "confirm");
    const admin = { ...onboardingAdmin(), grants };
    const m = await mountOnboarding(root("starter,permissions,done"), undefined, admin, undefined, {
      columns,
      rows,
    });
    await m.keys("{ArrowDown}{ArrowRight}");
    await until(m, /Allow these|Show rest/u);
    return { m, confirm };
  };

  describe.each(["key", "pointer"])("by %s", (way) => {
    it.each(SMALL)("wait for every rule, at %i x %i", async (columns, rows) => {
      const all = words(30);
      const { m, confirm } = await open(all, columns, rows);
      const press = (): Promise<void> =>
        way === "key"
          ? m.view.user.keyboard("c")
          : m.view.user.press(m.view.getByRole("button", { name: /Show rest|Allow these/u }));
      const allowed = (): boolean => confirm.mock.calls.length > 0;
      expect(await unseenWhenGranted(pressing(m, press), all, allowed)).toEqual([]);
      expect(confirm).toHaveBeenCalledTimes(1);
    });
  });

  it("are allowed at one press where all of it fits", async () => {
    const { m, confirm } = await open(undefined, 100, 40);
    await m.keys("c");
    await until(m, /General allowed/u);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("an import", () => {
  /** A home whose `.claude` and `.codex` hold `files`, picked and previewed. */
  const open = async (files: Readonly<Record<string, string>>, columns: number, rows: number) => {
    const home = mkdtempSync(join(tmpdir(), "sypi-read-first-"));
    scratch.push(home);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(home, name)), { recursive: true });
      writeFileSync(join(home, name), text);
    }
    const project = join(home, "project");
    mkdirSync(project);
    const transfer = inMemoryTransfer({}, undefined, { home, project });
    const admin = { ...onboardingAdmin(), transfer };
    const m = await mountOnboarding(root("import,done"), undefined, admin, undefined, {
      columns,
      rows,
    });
    await until(m, /Import everything/u);
    await m.keys(" {Enter}");
    await until(m, /Show rest|Confirm import/u);
    return { m, transfer };
  };

  it.each(SMALL)("is made only once every word was shown, at %i x %i", async (columns, rows) => {
    const all = words(90);
    const { m, transfer } = await open(
      {
        ".claude/CLAUDE.md": `${all.slice(0, 20).join("\n")}\n\n${all.slice(20, 40).join(" ")}`,
        ".codex/config.toml": `[mcp_servers.search]\ncommand = "/usr/bin/example"\nargs = ${JSON.stringify(all.slice(40, 60))}\n`,
        ".claude/skills/review/SKILL.md": skill("review", all.slice(60).join(" ")),
      },
      columns,
      rows,
    );
    const imported = (): boolean => transfer.imported.length > 0;
    expect(await unseenWhenGranted(m, all, imported)).toEqual([]);
    expect(transfer.imported).toHaveLength(1);
  });

  it("is made at one press where all of it fits, and says which texts it leaves unshown", async () => {
    const { m, transfer } = await open(
      { ".claude/skills/review/SKILL.md": skill("review", "Looks twice") },
      100,
      30,
    );
    const said = m.frame().replace(/[\s│]+/gu, " ");
    expect(said).toContain("Looks twice");
    expect(said).toContain("full texts of these skills are not shown here");
    expect(said).toContain("~/.claude/skills");
    expect(said).not.toContain("Hidden body");
    await m.keys("{Enter}");
    await pause();
    expect(transfer.imported).toHaveLength(1);
  });
});
