import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { eventually } from "../../../../helpers/eventually.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  createPaneHost,
  type PaneOwner,
} from "../../../../../apps/sypi/src/features/panes/model.ts";
import type { Env } from "../../../../../apps/sypi/src/features/multiplexers/drivers.ts";
import {
  multiplexersFeature,
  statusOf,
  titleText,
} from "../../../../../apps/sypi/src/features/multiplexers/index.ts";
import { createMux } from "../../../../../apps/sypi/src/features/multiplexers/service.ts";

type Values = Record<string, Record<string, unknown>>;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A directory of fake commands that record their arguments (one line per call, fields split by `|`). */
function fakes(
  names: readonly string[],
  replies: Record<string, string> = {},
  fail: readonly string[] = [],
) {
  const dir = mkdtempSync(join(tmpdir(), "sypi-fake-mux-"));
  dirs.push(dir);
  const log = join(dir, "calls.log");
  for (const name of names) {
    const script = `#!/bin/bash
printf '%s|%s\\n' "${name}" "$(IFS='|'; echo "$*")" >> '${log}'
${fail.includes(name) ? "echo 'boom' >&2; exit 1" : ""}
key="$1-$2"
f="${dir}/reply-$key"; [ -f "$f" ] || f="${dir}/reply-$1"
[ -f "$f" ] && cat "$f"
exit 0`;
    writeFileSync(join(dir, name), script);
    chmodSync(join(dir, name), 0o755);
  }
  for (const [key, text] of Object.entries(replies)) writeFileSync(join(dir, `reply-${key}`), text);
  const calls = (): string[] => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { dir, calls };
}

const config = (values: Values = {}) => createStore<SypiConfig>(testConfig(values));
const INSIDE: Record<string, Env> = {
  tmux: { TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%3" },
  zellij: { ZELLIJ: "0", ZELLIJ_SESSION_NAME: "s", ZELLIJ_PANE_ID: "7" },
  herdr: { HERDR_PANE_ID: "w1:p1", HERDR_WORKSPACE_ID: "w1", HERDR_TAB_ID: "w1:t1" },
  cmux: { CMUX_SURFACE_ID: "s", CMUX_WORKSPACE_ID: "w" },
  rex: { REX_SESSION: "x", REX_SERVER: "y", REX_BLOCK: "block:1" },
};
const rig = (id: string, dir: string, values: Values = {}, extra: Env = {}) => {
  const env: Env = { ...INSIDE[id], PATH: `${dir}:/usr/bin:/bin`, ...extra };
  const store = config(values);
  return { env, store, mux: createMux({ config: store, env: () => env }) };
};
const SPAWN = { title: "git", command: "lazygit", args: ["-p", "a b"], cwd: "/work" };

describe("opening a program as a native pane", () => {
  const REPLY_KEY = {
    tmux: "split-window",
    zellij: "action-new-pane",
    rex: "split",
    cmux: "new-split",
  };
  it.each([
    [
      "tmux",
      "tmux|split-window|-h|-l|50%|-t|%3|-c|/work|-P|-F|#{pane_id}|--|lazygit|-p|a b",
      "%9\n",
    ],
    [
      "zellij",
      "zellij|action|new-pane|-d|right|--cwd|/work|-n|git|--close-on-exit|--|lazygit|-p|a b",
      "terminal_4\n",
    ],
    [
      "rex",
      "rex|split|--split|right|--ratio|50|-b|block:1|-c|/work|--label|git|--json|--|lazygit|-p|a b",
      '{"block_ids":["block:2"]}',
    ],
    ["cmux", "cmux|new-split|right|--command|cd '/work' && 'lazygit' '-p' 'a b'", ""],
  ])("%s splits with the program's own command line", async (id, line, reply) => {
    const { dir, calls } = fakes([id], { [REPLY_KEY[id as keyof typeof REPLY_KEY]]: reply });
    const { mux } = rig(id, dir);
    await mux.open(SPAWN);
    expect(calls()[0]).toBe(line);
  });

  it("herdr splits the current pane, runs the command in it and names it", async () => {
    const { dir, calls } = fakes(["herdr"], {
      "pane-split": '{"result":{"pane":{"pane_id":"w1:p2"}}}',
    });
    const { mux } = rig("herdr", dir);
    await mux.open(SPAWN);
    expect(calls()).toEqual([
      "herdr|pane|split|--current|--direction|right|--cwd|/work",
      "herdr|pane|rename|w1:p2|git",
      "herdr|pane|run|w1:p2|cd '/work' && 'lazygit' '-p' 'a b'",
    ]);
  });

  it("a tab placement opens a tab and the direction and size settings steer a split", async () => {
    const { dir, calls } = fakes(["tmux"], { "new-window": "%5\n", "split-window": "%6\n" });
    const tab = rig("tmux", dir, { multiplexers: { placement: "tab" } });
    await tab.mux.open(SPAWN);
    const split = rig("tmux", dir, {
      multiplexers: { direction: "down", splitPercent: 30, focusNew: false },
    });
    await split.mux.open(SPAWN);
    expect(calls()[0]).toContain("tmux|new-window|-n|git|-c|/work|-P");
    expect(calls()[1]).toContain("split-window|-v|-l|30%|-t|%3|-c|/work|-P|-F|#{pane_id}|-d|--");
  });
});

describe("routing by setting", () => {
  it("off always uses the built-in way, auto only inside an installed multiplexer, on refuses", () => {
    const { dir } = fakes(["tmux"]);
    const inside = rig("tmux", dir);
    const outside = createMux({ config: config(), env: () => ({ PATH: dir }) });
    const missing = createMux({
      config: config(),
      env: () => ({ ...INSIDE["tmux"], PATH: "/nonexistent" }),
    });
    expect(inside.mux.route("off")).toEqual({ kind: "embedded" });
    expect(inside.mux.route("auto")).toEqual({ kind: "native", id: "tmux" });
    expect(outside.route("auto")).toEqual({ kind: "embedded" });
    expect(outside.route("on")).toMatchObject({ kind: "refused" });
    expect(missing.route("auto")).toEqual({ kind: "embedded" });
    expect(missing.route("on")).toMatchObject({
      reason: expect.stringContaining("tmux is not installed"),
    });
  });
});

const OFFICIAL: PaneOwner = { id: "panes", builtin: true };

describe("lazygit and Neovim in the pane host", () => {
  function host(values: Values, fail: readonly string[] = []) {
    const f = fakes(["tmux"], { "split-window": "%9\n" }, fail);
    const bin = join(f.dir, "lazygit");
    writeFileSync(bin, "#!/bin/bash\nexit 0\n");
    chmodSync(bin, 0o755);
    const { store, mux } = rig("tmux", f.dir, { panes: { lazygitCommand: bin }, ...values });
    const app = createAppStore({
      themeId: store.get().theme.id,
      runtime: { profile: "Default", workspace: f.dir },
    });
    const panes = createPaneHost({ app, config: store, actions: createActionRegistry(), mux });
    return { panes, calls: f.calls, store };
  }

  it("auto opens it as a tmux pane and keeps the embedded area empty", async () => {
    const { panes, calls } = host({});
    expect(await panes.open("lazygit", undefined, undefined, OFFICIAL)).toEqual({ ok: true });
    expect(calls()[0]).toContain("tmux|split-window|-h");
    expect(panes.store.get().panes).toEqual([]);
  });

  it("off keeps the embedded pane", async () => {
    const { panes, calls } = host({ multiplexers: { panes: "off" } });
    await panes.open("lazygit", undefined, undefined, OFFICIAL);
    expect(calls()).toEqual([]);
    expect(panes.store.get().panes.map((pane) => pane.id)).toEqual(["lazygit"]);
  });

  it("auto falls back to the embedded pane when the multiplexer fails, on reports the failure", async () => {
    const auto = host({}, ["tmux"]);
    expect(await auto.panes.open("lazygit", undefined, undefined, OFFICIAL)).toEqual({ ok: true });
    expect(auto.panes.store.get().panes).toHaveLength(1);
    const forced = host({ multiplexers: { panes: "on" } }, ["tmux"]);
    expect(await forced.panes.open("lazygit", undefined, undefined, OFFICIAL)).toEqual({
      ok: false,
      reason: "boom",
    });
    expect(forced.panes.store.get().panes).toEqual([]);
  });
});

describe("titles", () => {
  const SEEN = { type: "session.opened", sessionId: "s1", seq: 1, title: "Fix login" } as const;
  function state(...events: UiEvent[]) {
    const client = createClientStore({ schedule: () => () => undefined });
    client.push(SEEN, ...events);
    client.flush();
    client.switchSession("s1");
    return client.get();
  }

  it("reports running, waiting and ready from the session, in the configured words", () => {
    const cfg = testConfig({ multiplexers: { titleFormat: "[{status}] {title}" } });
    expect(titleText(cfg, state())).toBe("[ready] Fix login");
    const running = state({ type: "run.started", sessionId: "s1", seq: 2, runId: "r1" });
    expect(statusOf(running)).toBe("running");
    const waiting = state(
      { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" },
      { type: "approval.requested", sessionId: "s1", seq: 3, approvalId: "a1", prompt: "rm" },
    );
    expect(titleText(cfg, waiting)).toBe("[waiting for approval] Fix login");
    const words = testConfig({ multiplexers: { statusWaiting: "needs you" } });
    expect(titleText(words, waiting)).toBe("Fix login · needs you");
  });

  function mount(id: string, values: Values = {}, given: Record<string, string> = {}) {
    const replies: Record<string, string> = {
      "display-message": "orig-title\n",
      ...given,
      "block-inspect": '{"block":{"label":"shell","window_id":"window:1"}}',
    };
    const f = fakes([id]);
    const { env, store } = rig(id, f.dir, values);
    const ran: string[] = [];
    const mux = createMux({
      config: store,
      env: () => env,
      run: (_bin, args) => {
        ran.push([id, ...args].join("|"));
        return Promise.resolve(replies[`${args[0]}-${args[1]}`] ?? replies[args[0] ?? ""] ?? "");
      },
    });
    const client = createClientStore({ schedule: () => () => undefined });
    const stop = multiplexersFeature({ mux }).install({
      slots: createSlotRegistry(),
      client,
      app: createAppStore({
        themeId: store.get().theme.id,
        runtime: { profile: "p", workspace: "/w" },
      }),
      config: store,
      actions: createActionRegistry(),
    });
    return { ran, client, stop };
  }

  it("names the tmux pane after the session and its state, and puts the old title back", async () => {
    const { ran, client, stop } = mount("tmux");
    client.push(SEEN, { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" });
    client.flush();
    client.switchSession("s1");
    await eventually(() =>
      expect(ran.at(-1)).toBe("tmux|select-pane|-t|%3|-T|Fix login · running"),
    );
    stop();
    await eventually(() => expect(ran.at(-1)).toBe("tmux|select-pane|-t|%3|-T|orig-title"));
  });

  it("off leaves the title alone", () => {
    const { ran, stop } = mount("tmux", { multiplexers: { titles: "off" } });
    stop();
    expect(ran).toEqual([]);
  });

  it("zellij names the pane by its own id and undoes it", async () => {
    const { ran, stop } = mount("zellij");
    await eventually(() => expect(ran).toHaveLength(1));
    stop();
    await eventually(() =>
      expect(ran).toEqual([
        "zellij|action|rename-pane|-p|terminal_7|ready",
        "zellij|action|undo-rename-pane|-p|terminal_7",
      ]),
    );
  });

  const TAB = { multiplexers: { titleTarget: "tab" } };
  it("zellij renames the tab SyPi runs in, not the focused one, and names it back", async () => {
    const panes = [
      { id: 7, is_plugin: true, tab_id: 1, tab_name: "bar" },
      { id: 2, is_plugin: false, tab_id: 1, tab_name: "other" },
      { id: 7, is_plugin: false, tab_id: 4, tab_name: "my work" },
    ];
    const { ran, stop } = mount("zellij", TAB, { "action-list-panes": JSON.stringify(panes) });
    await eventually(() => expect(ran.at(-1)).toBe("zellij|action|rename-tab|--tab-id|4|ready"));
    stop();
    await eventually(() => expect(ran.at(-1)).toBe("zellij|action|rename-tab|--tab-id|4|my work"));
  });

  it("a zellij that cannot list panes renames the current tab and undoes it", async () => {
    const { ran, stop } = mount("zellij", TAB);
    await eventually(() => expect(ran.at(-1)).toBe("zellij|action|rename-tab|ready"));
    stop();
    await eventually(() => expect(ran.at(-1)).toBe("zellij|action|undo-rename-tab"));
  });

  it.each([
    ["a name the user chose", "0 build #1\n", "rename-window|-t|%3|--|build ##1"],
    ["tmux's automatic name", "1 zsh\n", "set-option|-w|-t|%3|automatic-rename|on"],
  ])("puts back %s on the tmux window", async (_what, reply, last) => {
    const { ran, stop } = mount("tmux", TAB, { "display-message": reply });
    await eventually(() => expect(ran.at(-1)).toBe("tmux|rename-window|-t|%3|--|ready"));
    stop();
    await eventually(() => expect(ran.at(-1)).toBe(`tmux|${last}`));
  });

  it("rex remembers the block's label and restores it", async () => {
    const { ran, stop } = mount("rex");
    await eventually(() => expect(ran.some((c) => c.includes("block|rename"))).toBe(true));
    stop();
    await eventually(() =>
      expect(ran.filter((call) => call.includes("rename"))).toEqual([
        "rex|block|rename|block:1|ready",
        "rex|block|rename|block:1|shell",
      ]),
    );
  });
});

const head = (calls: readonly string[]) =>
  calls.map((line) => line.split("|").slice(0, 4).join("|"));

describe("workspace layout", () => {
  function layout(id: string, values: Values = {}, inside = true) {
    const f = fakes([id], {
      "split-window": "%8\n",
      "action-new-pane": "terminal_9\n",
    });
    for (const tool of ["nvim", "lazygit"]) {
      writeFileSync(join(f.dir, tool), "#!/bin/bash\nexit 0\n");
      chmodSync(join(f.dir, tool), 0o755);
    }
    const { env, store } = rig(id, f.dir, {
      multiplexers: { titles: "off" },
      panes: { nvimCommand: join(f.dir, "nvim"), lazygitCommand: join(f.dir, "lazygit") },
      ...values,
    });
    const mux = createMux({
      config: store,
      env: () => (inside ? env : { PATH: env["PATH"] }),
    });
    const actions = createActionRegistry();
    multiplexersFeature({ mux }).install({
      slots: createSlotRegistry(),
      client: createClientStore({ schedule: () => () => undefined }),
      app: createAppStore({
        themeId: store.get().theme.id,
        runtime: { profile: "p", workspace: f.dir },
      }),
      config: store,
      actions,
    });
    return { actions, calls: f.calls };
  }

  it("opens the editor and git beside the agent without taking focus", async () => {
    const { actions, calls } = layout("tmux");
    expect(await actions.run("multiplexers.layout")).toEqual({ ok: true });
    const splits = calls().filter((line) => line.includes("split-window"));
    expect(head(splits)).toEqual(["tmux|split-window|-h|-l", "tmux|split-window|-v|-l"]);
    expect(splits[1]).toContain("|-t|%8|");
    expect(splits.join("\n")).toContain("-d|--");
  });

  it("zellij splits the focused pane, so each pane takes focus and the agent gets it back", async () => {
    const { actions, calls } = layout("zellij");
    expect(await actions.run("multiplexers.layout")).toEqual({ ok: true });
    expect(head(calls())).toEqual([
      "zellij|action|new-pane|-d",
      "zellij|action|new-pane|-d",
      "zellij|action|focus-pane-id|terminal_7",
    ]);
    expect(calls().join("\n")).not.toContain("--no-focus");
  });

  it("the layout settings choose what opens", async () => {
    const { actions, calls } = layout("tmux", {
      multiplexers: { titles: "off", layoutEditor: false },
    });
    await actions.run("multiplexers.layout");
    const splits = calls().filter((line) => line.includes("split-window"));
    expect(splits).toHaveLength(1);
    expect(splits[0]).toContain("lazygit");
  });

  it("says why when no multiplexer is around", async () => {
    const { actions } = layout("tmux", {}, false);
    expect(await actions.run("multiplexers.layout")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("not running inside"),
    });
  });
});
