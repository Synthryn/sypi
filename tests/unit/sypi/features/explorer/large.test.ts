import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { explorerConfig } from "../../../../../apps/sypi/src/config/domains/explorer.ts";
import { repoStatus } from "../../../../../apps/sypi/src/features/explorer/git.ts";
import { searchRows, treeRows } from "../../../../../apps/sypi/src/features/explorer/tree.ts";
import { cleanup, project } from "./fixture.ts";
import { mountFeature } from "../testing.tsx";
import { explorerFeature } from "../../../../../apps/sypi/src/features/explorer/index.tsx";
import { EXPLORER_OPEN } from "../../../../../apps/sypi/src/features/explorer/model.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const PATH = process.env["PATH"];
afterEach(() => {
  process.env["PATH"] = PATH;
  cleanup();
});

const DEFAULTS = explorerConfig((definition) => definition.default);
const many = (count: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`asset-${String(i).padStart(5, "0")}.txt`, ""]),
  );

/** Puts a `git` first on PATH that logs its arguments and fails `status`. */
function shimGit(): () => string {
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const box = project({ log: "" });
  writeFileSync(
    join(box, "git"),
    `#!/bin/sh\necho "$@" >> '${box}/log'\ncase " $* " in *" status "*) exit 128;; esac\nexec '${real}' "$@"\n`,
  );
  chmodSync(join(box, "git"), 0o755);
  process.env["PATH"] = `${box}${delimiter}${PATH ?? ""}`;
  return () => readFileSync(join(box, "log"), "utf8");
}

describe("a large or slow workspace", () => {
  it("finds a file far past the first thousands of one folder, and counts the rows left out", async () => {
    const root = project(many(5200));
    const hits = await searchRows(root, "asset-05199", DEFAULTS, false);
    expect(hits.rows.map((row) => row.id)).toEqual(["asset-05199.txt"]);
    const tree = await treeRows(root, new Set(), DEFAULTS, false);
    expect(tree.rows.at(-1)?.left).toBe(5200 - DEFAULTS.maxEntries);
  });

  it("is still a repository, with its ignore rules, when git status gives no answer", async () => {
    const root = project({ ".gitignore": "generated/\n", "a.ts": "", "generated/x": "" }, true);
    shimGit();
    const repo = await repoStatus(root);
    expect(repo?.unknown).toBe(true);
    const tree = await treeRows(root, new Set(), DEFAULTS, repo !== undefined);
    expect(tree.rows.map((row) => row.name)).toEqual(["a.ts"]);
  });

  it("draws only the rows in view, and the wheel reaches the last one without being pulled back", async () => {
    const m = await mountFeature(explorerFeature, ["sidebar.left", "palette"], {
      settings: { progress: { reduceMotion: true } },
      columns: 100,
      rows: 40,
    });
    const until = (check: () => void) =>
      eventually(async () => {
        await m.settle();
        check();
      });
    const mounted = () =>
      Object.keys(many(450)).filter((name) => m.view.queryByText(name) !== null).length;
    try {
      const root = project(many(450));
      m.app.set((state) => ({ ...state, runtime: { profile: "Default", workspace: root } }));
      await m.actions.run(EXPLORER_OPEN);
      await until(() => expect(m.view.frame()).toContain("asset-00000.txt"));
      await until(() => expect(mounted()).toBeLessThan(60));
      const wheel = async (to: string, by: number) => {
        for (let turn = 0; turn < 150 && !m.view.frame().includes(to); turn++) {
          const shown = m.view.frame().match(/asset-\d+\.txt/gu) ?? [];
          const middle = shown[Math.floor(shown.length / 2)] ?? "no row shown";
          await m.view.user.scroll(m.view.getByText(middle), by);
          await m.settle();
        }
        expect(m.view.frame()).toContain(to);
      };
      await wheel("asset-00449.txt", 10);
      expect(mounted()).toBeLessThan(60);
      // The cursor's row mounts again on the way up; it must not take the list with it.
      await wheel("asset-00040.txt", -10);
      await wheel("asset-00003.txt", -1);
      expect(m.view.frame()).not.toContain("asset-00000.txt");
      await m.view.user.keyboard("{End}");
      await until(() => expect(m.view.frame()).toContain("asset-00449.txt"));
      await m.view.user.keyboard("{Home}");
      await until(() => expect(m.view.frame()).toContain("asset-00000.txt"));
    } finally {
      await m.view.unmount();
    }
  });

  it("draws a window of a long list, and lists files once for a typed word", async () => {
    const root = project(many(450), true);
    const log = shimGit();
    const m = await mountFeature(explorerFeature, ["sidebar.left", "palette"], {
      settings: { progress: { reduceMotion: true } },
      columns: 100,
      rows: 40,
    });
    const until = (check: () => void) =>
      eventually(async () => {
        await m.settle();
        check();
      });
    try {
      m.app.set((state) => ({ ...state, runtime: { profile: "Default", workspace: root } }));
      await m.actions.run(EXPLORER_OPEN);
      await until(() => expect(m.view.frame()).toContain("asset-00000.txt"));
      expect(m.view.queryByText("asset-00449.txt")).toBeNull();
      await m.view.user.keyboard("asset");
      await until(() => expect(m.view.frame()).toContain("450 files match"));
      expect(log().match(/ls-files/gu)).toHaveLength(1);
    } finally {
      await m.view.unmount();
    }
  });
});
