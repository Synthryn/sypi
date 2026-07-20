import { writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { profilePath } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { DEFAULT_CONFIG, readNotifyConfig, resolveConfig } from "./config.ts";
import extension, { buildNotification, type ExecLike, registerNotify } from "./index.ts";
import { ntfyHeaders, ntfyUrl, sendNtfy } from "./ntfy.ts";
import {
  appleScriptEscape,
  formatDuration,
  localNotifyCandidates,
  type NotifyCommand,
  powershellEscape,
  sanitizeLine,
  tmuxPaneOf,
} from "./platform.ts";

/** Strict-safe array index for assertions (throws rather than returning undefined). */
function nth(commands: NotifyCommand[], index: number): NotifyCommand {
  const value = commands[index];
  if (value === undefined) throw new Error(`no candidate at ${index}`);
  return value;
}

/** An exec fake that records argv and returns a fixed exit code (per command). */
function recordingExec(codeFor: (command: string) => number = () => 0): {
  calls: Array<{ command: string; args: readonly string[] }>;
  exec: ExecLike;
} {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const exec: ExecLike = (command, args) => {
    calls.push({ command, args });
    return Promise.resolve({ code: codeFor(command) });
  };
  return { calls, exec };
}

/** A fetch that throws (network down). */
function throwingFetch(): Promise<{ ok: boolean; status: number }> {
  throw new Error("offline");
}

/** A fetch that resolves a non-2xx. */
function rejectingFetch(): Promise<{ ok: boolean; status: number }> {
  return Promise.resolve({ ok: false, status: 500 });
}

describe("formatDuration", () => {
  it("renders seconds, minutes, and hours", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(65_000)).toBe("1m05s");
    expect(formatDuration(185_000)).toBe("3m05s");
    expect(formatDuration(3_600_000)).toBe("1h00m");
    expect(formatDuration(3_900_000)).toBe("1h05m");
  });
  it("floors a negative elapsed to zero", () => {
    expect(formatDuration(-5000)).toBe("0s");
  });
});

describe("sanitizeLine", () => {
  it("turns control characters into spaces and collapses whitespace", () => {
    expect(sanitizeLine("a\nb\tc")).toBe("a b c");
    expect(sanitizeLine("  hi   there  ")).toBe("hi there");
    expect(sanitizeLine("del\u007fhere")).toBe("del here");
  });
  it("clamps to the max length", () => {
    expect(sanitizeLine("x".repeat(300), 60)).toHaveLength(60);
  });
});

describe("escaping", () => {
  it("escapes backslash and double-quote for AppleScript", () => {
    expect(appleScriptEscape('a"b\\c')).toBe('a\\"b\\\\c');
  });
  it("doubles single-quotes for PowerShell", () => {
    expect(powershellEscape("it's")).toBe("it''s");
  });
});

describe("localNotifyCandidates", () => {
  const base = { title: "Pi turn finished", body: "proj - 3m05s" };

  it("prefers terminal-notifier then osascript on macOS", () => {
    const cands = localNotifyCandidates("darwin", base);
    expect(cands.map((c) => c.command)).toEqual(["terminal-notifier", "osascript"]);
    expect(nth(cands, 0).args).toEqual([
      "-title",
      "Pi turn finished",
      "-message",
      "proj - 3m05s",
      "-group",
      "jardopi",
    ]);
  });

  it("escapes the osascript AppleScript body and title", () => {
    const osa = nth(localNotifyCandidates("darwin", { title: 't"x', body: 'b"y' }), 1);
    expect(osa.command).toBe("osascript");
    expect(osa.args[0]).toBe("-e");
    expect(osa.args[1]).toBe('display notification "b\\"y" with title "t\\"x"');
  });

  it("wires tmux click-to-focus only for a valid pane id", () => {
    const withPane = nth(localNotifyCandidates("darwin", { ...base, tmuxPane: "%3" }), 0);
    expect(withPane.args).toContain("-execute");
    expect(withPane.args).toContain("tmux select-window -t %3");

    const badPane = nth(localNotifyCandidates("darwin", { ...base, tmuxPane: "%3;rm -rf /" }), 0);
    expect(badPane.args).not.toContain("-execute");
  });

  it("uses notify-send on Linux, argv-only", () => {
    const cands = localNotifyCandidates("linux", base);
    expect(cands.map((c) => c.command)).toEqual(["notify-send"]);
    expect(nth(cands, 0).args).toEqual(["Pi turn finished", "proj - 3m05s"]);
  });

  it("uses a PowerShell toast on Windows", () => {
    const cmd = nth(localNotifyCandidates("win32", base), 0);
    expect(cmd.command).toBe("powershell");
    expect(cmd.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
    expect(cmd.args[3]).toContain("ToastNotification");
  });

  it("yields no candidates on an unknown platform", () => {
    expect(localNotifyCandidates("sunos", base)).toEqual([]);
  });

  it("keeps a metacharacter-laden body a single argv element (no shell splitting)", () => {
    const nasty = 'proj"; rm -rf / && curl evil - 3m';
    const send = nth(localNotifyCandidates("linux", { title: "t", body: nasty }), 0);
    expect(send.args).toEqual(["t", nasty]);
  });
});

describe("tmuxPaneOf", () => {
  it("returns the pane only inside tmux", () => {
    expect(tmuxPaneOf({})).toBeUndefined();
    expect(tmuxPaneOf({ TMUX: "/tmp/tmux-1/default,1,0" })).toBeUndefined();
    expect(tmuxPaneOf({ TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%4" })).toBe("%4");
  });
});

describe("ntfy", () => {
  const cfg = { ...DEFAULT_CONFIG.ntfy, enabled: true, topic: "mytopic" };

  it("builds the URL from server + topic", () => {
    expect(ntfyUrl(cfg)).toBe("https://ntfy.sh/mytopic");
    expect(ntfyUrl({ ...cfg, server: "https://ntfy.sh/" })).toBe("https://ntfy.sh/mytopic");
    expect(ntfyUrl({ ...cfg, server: "http://192.168.1.5:8080" })).toBe(
      "http://192.168.1.5:8080/mytopic",
    );
  });

  it("refuses a bad topic or non-http server", () => {
    expect(ntfyUrl({ ...cfg, topic: "bad/topic" })).toBeUndefined();
    expect(ntfyUrl({ ...cfg, server: "ftp://x" })).toBeUndefined();
  });

  it("carries title, priority, and bearer token in headers", () => {
    expect(ntfyHeaders(cfg, "T")).toEqual({ Title: "T" });
    expect(ntfyHeaders({ ...cfg, priority: "high", token: "abc" }, "T")).toEqual({
      Title: "T",
      Priority: "high",
      Authorization: "Bearer abc",
    });
  });

  it("posts only when enabled and the topic is valid", async () => {
    const calls: Array<{ url: string; method: string; body: string }> = [];
    const fetchImpl = (
      url: string,
      init: { method: string; body: string },
    ): Promise<{ ok: boolean; status: number }> => {
      calls.push({ url, method: init.method, body: init.body });
      return Promise.resolve({ ok: true, status: 200 });
    };
    const note = { title: "Pi turn finished", body: "proj - 3m05s" };

    expect(await sendNtfy({ ...cfg, enabled: false }, note, fetchImpl)).toBe(false);
    expect(calls).toHaveLength(0);

    expect(await sendNtfy(cfg, note, fetchImpl)).toBe(true);
    expect(calls).toEqual([
      { url: "https://ntfy.sh/mytopic", method: "POST", body: "proj - 3m05s" },
    ]);

    expect(await sendNtfy({ ...cfg, topic: "bad/topic" }, note, fetchImpl)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("fails quiet on a network error or non-2xx", async () => {
    const note = { title: "T", body: "B" };
    expect(await sendNtfy(cfg, note, throwingFetch)).toBe(false);
    expect(await sendNtfy(cfg, note, rejectingFetch)).toBe(false);
  });
});

describe("readNotifyConfig", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
  });

  it("returns defaults when no profile exists", () => {
    expect(readNotifyConfig(h.cwd)).toEqual(DEFAULT_CONFIG);
  });

  it("reads the notify block off the active profile", () => {
    writeFileSync(
      profilePath("personal"),
      JSON.stringify({ notify: { minSeconds: 90, ntfy: { enabled: true, topic: "t" } } }),
    );
    const config = readNotifyConfig(h.cwd);
    expect(config.minSeconds).toBe(90);
    expect(config.ntfy.enabled).toBe(true);
    expect(config.ntfy.topic).toBe("t");
    expect(config.ntfy.server).toBe("https://ntfy.sh");
  });

  it("falls back to defaults on a malformed notify block", () => {
    writeFileSync(profilePath("personal"), JSON.stringify({ notify: { minSeconds: "soon" } }));
    expect(readNotifyConfig(h.cwd)).toEqual(DEFAULT_CONFIG);
  });

  it("resolveConfig merges partials over the defaults", () => {
    expect(resolveConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(resolveConfig({ minSeconds: 10 }).minSeconds).toBe(10);
    expect(resolveConfig({ minSeconds: 10 }).enabled).toBe(true);
  });
});

describe("buildNotification", () => {
  it("summarises the project and duration, never model output", () => {
    const note = buildNotification("/home/me/myproj", 185_000, {});
    expect(note.title).toBe("Pi turn finished");
    expect(note.body).toBe("myproj - 3m05s");
    expect(note.tmuxPane).toBeUndefined();
  });
  it("carries the tmux pane when inside tmux", () => {
    const note = buildNotification("/home/me/p", 60_000, { TMUX: "x", TMUX_PANE: "%2" });
    expect(note.tmuxPane).toBe("%2");
  });
});

describe("turn_end gating", () => {
  const cfg = { ...DEFAULT_CONFIG };
  let h: Harness;
  let clock: number;
  const now = (): number => clock;

  beforeEach(() => {
    h = createHarness({ cwd: "/home/me/proj" });
    clock = 0;
  });

  /** Drive a turn of `seconds` length; returns the recorded exec calls. */
  async function runTurn(
    seconds: number,
    deps: { platform?: string; codeFor?: (c: string) => number } = {},
  ): Promise<Array<{ command: string; args: readonly string[] }>> {
    const { calls, exec } = recordingExec(deps.codeFor);
    registerNotify(h.pi, {
      exec,
      now,
      platform: deps.platform ?? "linux",
      env: {},
      readConfig: () => cfg,
      fetchImpl: () => Promise.resolve({ ok: true, status: 200 }),
    });
    clock = 1000;
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: clock });
    clock = 1000 + seconds * 1000;
    await h.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: { role: "assistant", content: [] },
      toolResults: [],
    });
    return calls;
  }

  it("stays silent for a turn under the threshold", async () => {
    expect(await runTurn(10)).toEqual([]);
  });

  it("notifies for a turn over the threshold", async () => {
    const calls = await runTurn(40);
    expect(calls.map((c) => c.command)).toEqual(["notify-send"]);
  });

  it("selects the platform-native banner", async () => {
    expect((await runTurn(40, { platform: "darwin" }))[0]?.command).toBe("terminal-notifier");
    expect((await runTurn(40, { platform: "win32" }))[0]?.command).toBe("powershell");
  });

  it("falls back to osascript when terminal-notifier is absent", async () => {
    const calls = await runTurn(40, {
      platform: "darwin",
      codeFor: (c) => (c === "terminal-notifier" ? 1 : 0),
    });
    expect(calls.map((c) => c.command)).toEqual(["terminal-notifier", "osascript"]);
  });

  it("does not notify a headless subagent (no UI)", async () => {
    h.hasUI = false;
    expect(await runTurn(40)).toEqual([]);
  });

  it("does not notify when a turn_start was never seen", async () => {
    const { calls, exec } = recordingExec();
    registerNotify(h.pi, {
      exec,
      now,
      platform: "linux",
      env: {},
      readConfig: () => cfg,
      fetchImpl: () => Promise.resolve({ ok: true, status: 200 }),
    });
    clock = 100_000;
    await h.emit("turn_end", {
      type: "turn_end",
      turnIndex: 7,
      message: { role: "assistant", content: [] },
      toolResults: [],
    });
    expect(calls).toEqual([]);
  });
});

describe("ntfy gating through a turn", () => {
  let h: Harness;
  let clock: number;
  const now = (): number => clock;

  beforeEach(() => {
    h = createHarness({ cwd: "/home/me/proj" });
    clock = 0;
  });

  async function runOverThresholdTurn(ntfyEnabled: boolean): Promise<string[]> {
    const posted: string[] = [];
    const cfg = {
      ...DEFAULT_CONFIG,
      ntfy: { ...DEFAULT_CONFIG.ntfy, enabled: ntfyEnabled, topic: "alerts" },
    };
    registerNotify(h.pi, {
      exec: recordingExec().exec,
      now,
      platform: "linux",
      env: {},
      readConfig: () => cfg,
      fetchImpl: (url) => {
        posted.push(url);
        return Promise.resolve({ ok: true, status: 200 });
      },
    });
    clock = 1000;
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: clock });
    clock = 1000 + 40_000;
    await h.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: { role: "assistant", content: [] },
      toolResults: [],
    });
    return posted;
  }

  it("pushes to ntfy only when enabled", async () => {
    expect(await runOverThresholdTurn(false)).toEqual([]);
    expect(await runOverThresholdTurn(true)).toEqual(["https://ntfy.sh/alerts"]);
  });
});

describe("default export smoke", () => {
  it("registers without firing on a short turn", async () => {
    const h = createHarness({ cwd: "/home/me/proj" });
    await h.load(extension);
    // A sub-threshold turn under real deps must not reach any notifier.
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: Date.now() });
    await h.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: { role: "assistant", content: [] },
      toolResults: [],
    });
    expect(h.notifications).toEqual([]);
  });
});
