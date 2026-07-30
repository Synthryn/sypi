import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { profilePath, resetExtConfigWarnings } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { DEFAULT_CONFIG, readNotifyConfig } from "./config.ts";
import extension, { buildNotification, type ExecLike, registerNotify } from "./index.ts";
import { ntfyHeaders, ntfyUrl, sendNtfy } from "./ntfy.ts";
import type { TokenStore } from "./secrets.ts";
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

/** An in-memory keyring stand-in; never touches the real OS credential store. */
function memoryTokenStore(initial?: string): {
  store: TokenStore;
  value: () => string | undefined;
} {
  let current = initial;
  return {
    store: {
      get: () => Promise.resolve(current),
      set: (secret: string) => {
        current = secret;
        return Promise.resolve();
      },
    },
    value: () => current,
  };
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
      "sypi",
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

  it("carries title, priority, and the passed-in bearer token in headers", () => {
    expect(ntfyHeaders(cfg, "T", "")).toEqual({ Title: "T" });
    expect(ntfyHeaders({ ...cfg, priority: "high" }, "T", "abc")).toEqual({
      Title: "T",
      Priority: "high",
      Authorization: "Bearer abc",
    });
  });

  it("posts only when enabled and the topic is valid", async () => {
    const calls: Array<{ url: string; method: string; body: string; auth?: string }> = [];
    const fetchImpl = (
      url: string,
      init: { method: string; body: string; headers: Record<string, string> },
    ): Promise<{ ok: boolean; status: number }> => {
      const auth = init.headers["Authorization"];
      calls.push({
        url,
        method: init.method,
        body: init.body,
        ...(auth !== undefined && { auth }),
      });
      return Promise.resolve({ ok: true, status: 200 });
    };
    const note = { title: "Pi turn finished", body: "proj - 3m05s" };

    expect(await sendNtfy({ ...cfg, enabled: false }, note, fetchImpl, "tok")).toBe(false);
    expect(calls).toHaveLength(0);

    expect(await sendNtfy(cfg, note, fetchImpl, "tok")).toBe(true);
    expect(calls).toEqual([
      { url: "https://ntfy.sh/mytopic", method: "POST", body: "proj - 3m05s", auth: "Bearer tok" },
    ]);

    expect(await sendNtfy({ ...cfg, topic: "bad/topic" }, note, fetchImpl, "tok")).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("fails quiet on a network error or non-2xx", async () => {
    const note = { title: "T", body: "B" };
    expect(await sendNtfy(cfg, note, throwingFetch, "tok")).toBe(false);
    expect(await sendNtfy(cfg, note, rejectingFetch, "tok")).toBe(false);
  });
});

describe("readNotifyConfig", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
    resetExtConfigWarnings();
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

  it("honors project settings only when trusted", () => {
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir);
    writeFileSync(join(dir, "profile.json"), JSON.stringify({ notify: { minSeconds: 7 } }));
    expect(readNotifyConfig(h.cwd, undefined, false).minSeconds).toBe(30);
    expect(readNotifyConfig(h.cwd, undefined, true).minSeconds).toBe(7);
  });

  it("falls back to defaults on a malformed notify block", () => {
    writeFileSync(profilePath("personal"), JSON.stringify({ notify: { minSeconds: "soon" } }));
    expect(readNotifyConfig(h.cwd)).toEqual(DEFAULT_CONFIG);
  });

  it("never surfaces the ntfy token as config (it is a keyring secret)", () => {
    writeFileSync(
      profilePath("personal"),
      JSON.stringify({ notify: { ntfy: { enabled: true, topic: "t", token: "sekret" } } }),
    );
    const config = readNotifyConfig(h.cwd);
    expect(config.ntfy.topic).toBe("t");
    expect(JSON.stringify(config)).not.toContain("sekret");
  });

  it("warns once and falls back to the default on a bad value", () => {
    writeFileSync(
      profilePath("personal"),
      JSON.stringify({ notify: { minSeconds: "soon", ntfy: { topic: 5 } } }),
    );
    const bad: Array<{ message: string; key: string }> = [];
    const onBadKey = (message: string, key: string): void => {
      bad.push({ message, key });
    };
    const first = readNotifyConfig(h.cwd, onBadKey);
    expect(first.minSeconds).toBe(DEFAULT_CONFIG.minSeconds);
    expect(first.ntfy.topic).toBe("");
    expect(bad.map((b) => b.key).toSorted()).toEqual(["minSeconds", "topic"]);

    // A second read with a still-bad profile must not re-warn (once per session).
    readNotifyConfig(h.cwd, onBadKey);
    expect(bad).toHaveLength(2);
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
      tokenStore: memoryTokenStore("tok").store,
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

describe("ntfy token (keyring)", () => {
  let h: Harness;
  let clock: number;
  const now = (): number => clock;

  beforeEach(() => {
    h = createHarness({ cwd: "/home/me/proj" });
    clock = 0;
  });

  /** Drive one over-threshold turn with ntfy enabled; capture the pushes' auth header. */
  async function runNtfyTurn(
    store: TokenStore,
  ): Promise<Array<{ url: string; auth: string | undefined }>> {
    const posts: Array<{ url: string; auth: string | undefined }> = [];
    const cfg = {
      ...DEFAULT_CONFIG,
      ntfy: { ...DEFAULT_CONFIG.ntfy, enabled: true, topic: "alerts" },
    };
    registerNotify(h.pi, {
      exec: recordingExec().exec,
      now,
      platform: "linux",
      env: {},
      readConfig: () => cfg,
      tokenStore: store,
      fetchImpl: (url, init) => {
        posts.push({ url, auth: init.headers["Authorization"] });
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
    return posts;
  }

  it("reads the bearer token from the keyring, not the profile", async () => {
    // Keyring holds the real token; the profile carries a DIFFERENT one to be ignored.
    writeFileSync(
      profilePath("personal"),
      JSON.stringify({
        notify: { ntfy: { enabled: true, topic: "alerts", token: "from-profile" } },
      }),
    );
    const posts = await runNtfyTurn(memoryTokenStore("from-keyring").store);
    expect(posts).toEqual([{ url: "https://ntfy.sh/alerts", auth: "Bearer from-keyring" }]);
    // The profile plaintext must not leak into the push.
    expect(posts[0]?.auth).not.toContain("from-profile");
  });

  it("migrates a legacy profile token into the keyring, then strips the profile", async () => {
    writeFileSync(
      profilePath("personal"),
      JSON.stringify({ notify: { ntfy: { enabled: true, topic: "alerts", token: "legacy" } } }),
    );
    const keyring = memoryTokenStore(); // empty keyring
    const posts = await runNtfyTurn(keyring.store);

    // The push used the migrated token...
    expect(posts).toEqual([{ url: "https://ntfy.sh/alerts", auth: "Bearer legacy" }]);
    // ...it now lives in the keyring...
    expect(keyring.value()).toBe("legacy");
    // ...and the plaintext copy is gone from the profile, other keys preserved.
    const raw = readFileSync(profilePath("personal"), "utf8");
    expect(raw).not.toContain("legacy");
    const reparsed = JSON.parse(raw) as { notify?: { ntfy?: Record<string, unknown> } };
    expect(reparsed.notify?.ntfy?.["token"]).toBeUndefined();
    expect(reparsed.notify?.ntfy?.["topic"]).toBe("alerts");
  });

  it("skips the push and warns once across turns when no token is stored", async () => {
    const posts: string[] = [];
    const cfg = {
      ...DEFAULT_CONFIG,
      ntfy: { ...DEFAULT_CONFIG.ntfy, enabled: true, topic: "alerts" },
    };
    registerNotify(h.pi, {
      exec: recordingExec().exec,
      now,
      platform: "linux",
      env: {},
      readConfig: () => cfg,
      tokenStore: memoryTokenStore().store, // empty keyring, no legacy profile token
      fetchImpl: (url) => {
        posts.push(url);
        return Promise.resolve({ ok: true, status: 200 });
      },
    });
    for (const turnIndex of [0, 1]) {
      clock = 1000 + turnIndex * 100_000;
      await h.emit("turn_start", { type: "turn_start", turnIndex, timestamp: clock });
      clock += 40_000;
      await h.emit("turn_end", {
        type: "turn_end",
        turnIndex,
        message: { role: "assistant", content: [] },
        toolResults: [],
      });
    }
    expect(posts).toEqual([]); // never pushes without a token
    const warns = h.notifications.filter((n) => n.message.includes("no bearer token"));
    expect(warns).toHaveLength(1); // warned exactly once across both turns
    expect(warns[0]?.level).toBe("warning");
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
