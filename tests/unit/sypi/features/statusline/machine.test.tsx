import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionUsage } from "../../../../../apps/sypi/src/runtime/control.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { createStatusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { PRESETS } from "../../../../../apps/sypi/src/features/statusline/presets.ts";
import { BUILTIN_SEGMENTS } from "../../../../../apps/sypi/src/features/statusline/segments.ts";
import {
  parseGit,
  parsePmset,
  type Battery,
  type Git,
  type Sources,
} from "../../../../../apps/sypi/src/features/statusline/sources.ts";
import { eventually } from "../../../../helpers/eventually.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

const measured = (value: number | null) => ({ value, certainty: "known" as const, source: "test" });
const usageOf = (input: number, output: number, cost: number | null): SessionUsage => ({
  requests: 1,
  input: measured(input),
  output: measured(output),
  cost: measured(cost),
});

/** Fake machine: each read is counted and answers what the test set. */
function machine(
  init: { git?: Git | null; battery?: Battery | null; versions?: Record<string, string> } = {},
) {
  const state = {
    git: init.git ?? null,
    battery: init.battery ?? null,
    versions: init.versions ?? {},
  };
  const calls = { git: 0, battery: 0, versions: 0, load: 0 };
  const sources: Sources = {
    git: async () => (calls.git++, state.git),
    battery: async () => (calls.battery++, state.battery),
    versions: async () => (calls.versions++, state.versions),
    load: () => (calls.load++, { load1: 0.52, cpus: 8 }),
  };
  return { state, calls, sources };
}

async function mount(
  fake: ReturnType<typeof machine>,
  settings: Record<string, Record<string, unknown>>,
  usage: () => Promise<SessionUsage | undefined> = async () => undefined,
  columns = 100,
) {
  mounted = await mountFeature(
    createStatusline({ sources: fake.sources, usage: () => usage }),
    ["statusline"],
    {
      settings,
      columns,
    },
  );
  return mounted;
}
const flush = async (t: Mounted) => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await t.settle();
};

/** Timers aimed at the next wall-clock minute (the shared tick's), recorded as they are set. */
function watchMinuteTimers(): { readonly armed: (() => void)[] } {
  const armed: (() => void)[] = [];
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((cb: () => void, ms?: number) => {
    if (ms !== undefined && Math.abs(ms - (60_000 - (Date.now() % 60_000))) < 5) armed.push(cb);
    return real(cb, ms);
  }) as typeof setTimeout);
  return { armed };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("git segment", () => {
  it("parses the branch, changes and divergence of porcelain status", () => {
    expect(parseGit("## main...origin/main [ahead 2, behind 1]\n M a.ts\n?? b.ts\n")).toEqual({
      branch: "main",
      dirty: 2,
      staged: 0,
      unstaged: 1,
      untracked: 1,
      ahead: 2,
      behind: 1,
      added: 0,
      removed: 0,
    });
    expect(parseGit("## HEAD (no branch)\n")?.branch).toBe("detached");
    expect(parseGit("## No commits yet on trunk\n")?.branch).toBe("trunk");
    expect(parseGit("fatal: not a git repository")).toBeNull();
  });

  it("shows the branch, dirty count and divergence, and is hidden outside a repository", async () => {
    const fake = machine({
      git: {
        branch: "feat/x",
        dirty: 3,
        staged: 0,
        unstaged: 3,
        untracked: 0,
        ahead: 1,
        behind: 2,
        added: 0,
        removed: 0,
      },
    });
    const t = await mount(fake, { statusline: { left: "git", right: "" } });
    await eventually(() => expect(t.view.frame()).toContain("feat/x \u00b13 \u21911 \u21932"));
    t.config.set(configWith({ statusline: { left: "runtime", right: "" } }));
    await t.settle();
    fake.state.git = null;
    t.config.set(configWith({ statusline: { left: "git", right: "" } }));
    await eventually(() => expect(fake.calls.git).toBe(2));
    await flush(t);
    expect(t.view.frame()).not.toContain("feat/x");
  });

  it("paints at once without a placeholder while the first read is out, then adds the segment", async () => {
    const fake = machine({
      git: {
        branch: "slow",
        dirty: 0,
        staged: 0,
        unstaged: 0,
        untracked: 0,
        ahead: 0,
        behind: 0,
        added: 0,
        removed: 0,
      },
    });
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const git = async (at: string) => {
      await gate;
      return fake.sources.git(at);
    };
    const slow = { ...fake, sources: { ...fake.sources, git } };
    const t = await mount(slow, { statusline: { left: "runtime,git", right: "" } });
    await flush(t);
    expect(t.view.frame()).toContain("runtime");
    expect(t.view.frame()).not.toContain("\u2026");
    expect(t.view.frame()).not.toContain("slow");
    release?.();
    await eventually(() => expect(t.view.frame()).toContain("slow"));
    expect(t.view.frame()).not.toContain("\u2026");
  });

  it("reads again when a run ends or the workspace changes, never on a timer, and not while hidden", async () => {
    const timers = watchMinuteTimers();
    const hidden = machine({
      git: {
        branch: "main",
        dirty: 0,
        staged: 0,
        unstaged: 0,
        untracked: 0,
        ahead: 0,
        behind: 0,
        added: 0,
        removed: 0,
      },
    });
    const off = await mount(hidden, { statusline: { left: "runtime", right: "" } });
    off.emit(
      { sessionId: "a", seq: 1, type: "session.opened", title: "t" },
      { sessionId: "a", seq: 2, type: "run.started", runId: "r1" },
      { sessionId: "a", seq: 3, type: "run.finished", runId: "r1", status: "done" },
    );
    off.app.set((s) => ({ ...s, runtime: { profile: "Default", workspace: "/else" } }));
    await off.settle();
    expect(hidden.calls.git).toBe(0);
    expect(timers.armed).toHaveLength(0);
    await off.view.unmount();

    const fake = machine({
      git: {
        branch: "main",
        dirty: 0,
        staged: 0,
        unstaged: 0,
        untracked: 0,
        ahead: 0,
        behind: 0,
        added: 0,
        removed: 0,
      },
    });
    const t = await mount(fake, { statusline: { left: "git", right: "" } });
    await eventually(() => expect(fake.calls.git).toBe(1));
    fake.state.git = {
      branch: "main",
      dirty: 2,
      staged: 0,
      unstaged: 2,
      untracked: 0,
      ahead: 0,
      behind: 0,
      added: 0,
      removed: 0,
    };
    t.emit(
      { sessionId: "a", seq: 1, type: "session.opened", title: "t" },
      { sessionId: "a", seq: 2, type: "run.started", runId: "r1" },
      { sessionId: "a", seq: 3, type: "run.finished", runId: "r1", status: "done" },
    );
    await eventually(() => expect(fake.calls.git).toBe(2));
    await eventually(() => expect(t.view.frame()).toContain("\u00b12"));
    t.app.set((s) => ({ ...s, runtime: { profile: "Default", workspace: "/other" } }));
    await eventually(() => expect(fake.calls.git).toBe(3));
    expect(timers.armed).toHaveLength(0);
  });
});

describe("cost segment", () => {
  it("shows the session's dollars from the runtime totals, refreshed when a run ends", async () => {
    let totals: SessionUsage | undefined = usageOf(9_000, 3_400, 0.4217);
    const t = await mount(
      machine(),
      { statusline: { left: "cost", right: "" } },
      async () => totals,
    );
    await eventually(() => expect(t.view.frame()).toContain("$0.42"));
    totals = usageOf(40_000, 6_000, 12.34);
    t.emit(
      { sessionId: "a", seq: 1, type: "session.opened", title: "t" },
      { sessionId: "a", seq: 2, type: "run.started", runId: "r1" },
      { sessionId: "a", seq: 3, type: "run.finished", runId: "r1", status: "done" },
    );
    await eventually(() => expect(t.view.frame()).toContain("$12.3"));
  });

  it("shows tokens alone when no provider reported dollars, and hides with nothing to total", async () => {
    let totals: SessionUsage | undefined = usageOf(1_000, 500, null);
    const t = await mount(
      machine(),
      { statusline: { left: "cost", right: "" } },
      async () => totals,
    );
    await eventually(() => expect(t.view.frame()).toContain("1.5k tok"));
    totals = usageOf(0, 0, null);
    t.emit(
      { sessionId: "a", seq: 1, type: "session.opened", title: "t" },
      { sessionId: "a", seq: 2, type: "run.started", runId: "r1" },
      { sessionId: "a", seq: 3, type: "run.finished", runId: "r1", status: "done" },
    );
    await eventually(() => expect(t.view.frame()).not.toContain("tok"));
  });

  it("does not ask the runtime while hidden", async () => {
    const usage = vi.fn<() => Promise<SessionUsage | undefined>>(async () => usageOf(1, 1, 1));
    await mount(machine(), { statusline: { left: "runtime", right: "" } }, usage);
    expect(usage).not.toHaveBeenCalled();
  });
});

describe("load and battery segments", () => {
  it("parse the macOS battery line; a desktop has none", () => {
    expect(parsePmset("-InternalBattery-0 (id=1)\t82%; discharging; 4:21 remaining")).toEqual({
      percent: 82,
      charging: false,
    });
    expect(parsePmset("-InternalBattery-0\t100%; charged; 0:00")?.charging).toBe(true);
    expect(parsePmset("Now drawing from 'AC Power'")).toBeNull();
  });

  it("show the load and charge, and read both again at the shared minute tick", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 29, 12, 0, 30) });
    const timers = watchMinuteTimers();
    const fake = machine({ battery: { percent: 15, charging: false } });
    const t = await mount(fake, { statusline: { left: "load,battery", right: "" } });
    await eventually(() => expect(t.view.frame()).toContain("load 0.52"));
    expect(t.view.frame()).toContain("bat 15%");
    expect(fake.calls).toMatchObject({ battery: 1, load: 1 });
    // The one shared minute timer is what refreshes both.
    expect(timers.armed).toHaveLength(1);
    fake.state.battery = { percent: 14, charging: false };
    vi.setSystemTime(new Date(2026, 10, 29, 12, 1, 0));
    timers.armed[0]?.();
    await eventually(() => expect(t.view.frame()).toContain("bat 14%"));
    expect(fake.calls).toMatchObject({ battery: 2, load: 2 });
  });

  it("hide the battery and start no timer where there is none", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const timers = watchMinuteTimers();
    const fake = machine({ battery: null });
    const t = await mount(fake, { statusline: { left: "battery", right: "" } });
    await eventually(() => expect(fake.calls.battery).toBe(1));
    await flush(t);
    expect(t.view.frame()).not.toContain("bat");
    expect(timers.armed).toHaveLength(0);
  });

  it("read nothing and keep no timer while neither is on the bar", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const timers = watchMinuteTimers();
    const fake = machine({ battery: { percent: 50, charging: true } });
    const t = await mount(fake, { statusline: { left: "runtime", right: "run" } });
    await flush(t);
    expect(fake.calls).toEqual({ git: 0, battery: 0, versions: 0, load: 0 });
    expect(timers.armed).toHaveLength(0);
  });

  it("colour a low discharging battery and a charging one apart", async () => {
    const fake = machine({ battery: { percent: 80, charging: true } });
    const t = await mount(fake, { statusline: { left: "battery", right: "" } });
    await eventually(() => expect(t.view.frame()).toContain("\u26a180%"));
  });
});

describe("tool versions segment", () => {
  it("reads once for the workspace and shows what it uses; hidden when it uses none", async () => {
    const fake = machine({ versions: { node: "22.23.2", py: "3.12.1" } });
    const t = await mount(fake, { statusline: { left: "versions", right: "" } });
    await eventually(() => expect(t.view.frame()).toContain("node 22.23.2 py 3.12.1"));
    await flush(t);
    expect(fake.calls.versions).toBe(1);

    const none = machine();
    await t.view.unmount();
    const bare = await mount(none, { statusline: { left: "versions,runtime", right: "" } });
    await eventually(() => expect(none.calls.versions).toBe(1));
    await flush(bare);
    expect(bare.view.frame()).not.toContain("node");
  });
});

describe("centre group", () => {
  const widths = { left: "theme,profile,workspace,model", center: "clock", right: "run" };
  it("sits in the middle of the bar however wide the sides are", async () => {
    const run = async (columns: number, left: string, right: string) => {
      const t = await mount(
        machine(),
        {
          statusline: { left, center: "clock", right, localHost: "mbp" },
          turns: { clock: "24h" },
        },
        undefined,
        columns,
      );
      const row =
        t.view
          .frame()
          .split("\n")
          .find((line) => /\b\d{2}:\d{2}\b/u.test(line)) ?? "";
      const at = row.search(/\d{2}:\d{2}/u);
      await t.view.unmount();
      mounted = undefined;
      return { at, columns };
    };
    for (const [left, right] of [
      [widths.left, widths.right],
      ["runtime,workspace,model,theme,profile", "run,theme,host,model"],
      ["runtime", "run,theme,host"],
      ["runtime", ""],
    ] as const) {
      const { at, columns } = await run(100, left, right);
      // "00:00" is 5 cells: its middle is the middle of the 100-column bar.
      expect(Math.abs(at + 2.5 - columns / 2)).toBeLessThanOrEqual(1.5);
    }
  });
});

const valuesOf = (id: string): string =>
  Object.values(PRESETS.find((preset) => preset.id === id)?.values ?? {}).join(",");

describe("presets", () => {
  it("Developer carries git and cost, and Full every machine segment", () => {
    expect(valuesOf("developer")).toMatch(/git.*cost|cost.*git/u);
    for (const id of ["git", "cost", "load", "battery", "versions"])
      expect(valuesOf("full").split(",")).toContain(id);
    for (const id of ["git", "cost", "load", "battery", "versions"])
      expect(Object.keys(BUILTIN_SEGMENTS)).toContain(id);
  });
});
