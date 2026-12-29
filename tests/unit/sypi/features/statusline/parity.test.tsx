import { homedir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStatusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import type { Sources } from "../../../../../apps/sypi/src/features/statusline/sources.ts";
import { mountShell } from "../../shell/testing.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const sources: Sources = {
  git: async () => ({
    branch: "feat/x",
    dirty: 5,
    staged: 1,
    unstaged: 2,
    untracked: 3,
    ahead: 1,
    behind: 0,
    added: 0,
    removed: 0,
  }),
  battery: async () => null,
  versions: async () => ({}),
  load: () => ({ load1: 0, cpus: 1 }),
};

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 7));
});
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.stop();
  mounted = undefined;
});

/** The text of the status line in one interface: the frame with the stand-in surfaces dropped. */
async function bar(mode: string, statusline: Record<string, unknown>): Promise<string> {
  mounted = await mountShell(
    [createStatusline({ sources })],
    {
      ui: { mode },
      turns: { clock: "24h" },
      statusline: { left: "workspace,git,clock", center: "", right: "", ...statusline },
    },
    { columns: 120, rows: 34 },
  );
  mounted.app.set((state) => ({
    ...state,
    runtime: { profile: "Default", workspace: `${homedir()}/work/app` },
  }));
  await eventually(async () => {
    await mounted?.settle();
    expect(mounted?.view.frame()).toContain("\u2191");
  });
  const lines = mounted.view.frame().split("\n");
  return lines.find((line) => /\d\d:\d\d/u.test(line)) ?? "";
}

/** Every setting that shapes a segment's text, with what each interface's row must then show. */
const CASES: readonly (readonly [string, Record<string, unknown>, RegExp])[] = [
  ["clock seconds", { clockSeconds: true }, /09:05:07/u],
  ["clock minutes", { clockSeconds: false }, /09:05(?!:)/u],
  ["workspace name", { workspaceStyle: "name" }, /^(?:.*\u2502)?\s*app\b.*feat\/x/u],
  ["workspace short", { workspaceStyle: "short" }, /~\/w\/app/u],
  ["workspace path", { workspaceStyle: "path" }, /~\/work\/app/u],
  ["git count", { gitDetail: "count" }, /feat\/x \u00b15 \u21911/u],
  ["git split", { gitDetail: "split" }, /feat\/x \+1 ~2 \?3 \u21911/u],
  ["git without detail", { gitDetail: "none" }, /feat\/x \u21911/u],
  ["git without branch", { gitBranch: false, gitDetail: "split" }, /\+1 ~2 \?3 \u21911/u],
  ["segment icon", { segmentIcons: "clock=@" }, /@ 09:05/u],
  ["separator style", { separatorStyle: "pipe" }, /\u2502 .*\u2502 /u],
];

describe("statusline settings reach every interface", () => {
  for (const [name, settings, expected] of CASES) {
    it(`${name}: full, zen and minimal draw it alike`, async () => {
      for (const mode of ["full", "zen", "minimal"]) {
        const row = await bar(mode, settings);
        expect(row, `${mode}: ${row}`).toMatch(expected);
        await mounted?.stop();
        mounted = undefined;
      }
    });
  }
});

describe("the default statusline is the same in every interface", () => {
  for (const mode of ["full", "zen", "minimal"]) {
    it(`${mode}: runtime, workspace, then git, model, clock and profile, with no placeholder`, async () => {
      mounted = await mountShell(
        [createStatusline({ sources })],
        { ui: { mode }, turns: { clock: "24h" } },
        { columns: 160, rows: 34 },
      );
      const row = () =>
        mounted?.view
          .frame()
          .split("\n")
          .find((line) => line.includes("runtime")) ?? "";
      expect(row()).not.toContain("\u2026");
      mounted.app.set((state) => ({
        ...state,
        runtime: { profile: "Default", workspace: `${homedir()}/work/app`, model: "acme/fast-1" },
      }));
      await eventually(async () => {
        await mounted?.settle();
        expect(row()).toContain("\u2191");
      });
      const order = ["runtime", "~/work/app", "feat/x", "fast-1", "09:05", "Default"].map((text) =>
        row().indexOf(text),
      );
      expect(order, row()).not.toContain(-1);
      expect(order, row()).toEqual(order.toSorted((a, b) => a - b));
    });
  }
});

describe("context and host read alike in every interface", () => {
  for (const mode of ["full", "zen", "minimal"]) {
    it(`${mode}: the context share (a meter in minimal) and this machine plus the remote host`, async () => {
      mounted = await mountShell(
        [
          createStatusline({ sources }),
          {
            id: "context-stand-in",
            install: ({ slots }) => {
              slots.declare("statusline.segment.context", () => ({ text: "ctx 18%" }));
              return () => {};
            },
          },
        ],
        {
          ui: { mode },
          statusline: {
            left: "workspace",
            center: "",
            right: "context,host",
            localHost: "mbp",
            runtimeHost: "build-host",
          },
        },
        { columns: 120, rows: 34 },
      );
      mounted.app.set((state) => ({
        ...state,
        runtime: { profile: "Default", workspace: `${homedir()}/work/app` },
        context: { percent: 18, certainty: "known" },
      }));
      const row = () =>
        mounted?.view
          .frame()
          .split("\n")
          .find((line) => line.includes("18%")) ?? "";
      await eventually(async () => {
        await mounted?.settle();
        expect(row()).toContain("mbp+build-host");
      });
      expect(row(), row()).toMatch(mode === "minimal" ? /[█▌▏▎▍▋▊▉].*\s18%/u : /ctx 18%/u);
    });
  }
});
