// A live terminal session: the built client in a real PTY (driver.py keeps the screen model).
// Everything waits on observable screen state; nothing sleeps for correctness.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { existsSync, mkdtempSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { hitOf, idsOf, nodeOf, tailInspect } from "./inspect.mjs";

const DRIVER = join(dirname(fileURLToPath(import.meta.url)), "driver.py");
const VENV_PYTHON = join(homedir(), ".omp/agent/skills/virtual-kitty-shot/.venv/bin/python");
// The detached runtime and the plugin hosts it owns: a host is its package's main.js under the state
// directory plus the small supervisor that wraps it; both go when the runtime does.
const RUNTIME =
  /packages\/runtime\/src\/main\.js|\/state\/plugin-packages\/|-e\s+(?:\\012|\n)const \{spawn\}/u;
const sgrMouse = (mouse) =>
  mouse.includes("1006") &&
  (mouse.includes("1000") || mouse.includes("1002") || mouse.includes("1003"));

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** A failed expectation: carries the screen text at the moment it failed. */
export class E2EError extends Error {}

const KEYS = {
  enter: "\r",
  return: "\r",
  esc: "\x1b",
  escape: "\x1b",
  tab: "\t",
  "s-tab": "\x1b[Z",
  backspace: "\x7f",
  delete: "\x1b[3~",
  space: " ",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  pageup: "\x1b[5~",
  pagedown: "\x1b[6~",
  "s-enter": "\x1b[13;2u",
  "a-enter": "\x1b\r",
  f1: "\x1bOP",
  f2: "\x1bOQ",
  f3: "\x1bOR",
  f4: "\x1bOS",
  f5: "\x1b[15~",
  f6: "\x1b[17~",
  f7: "\x1b[18~",
  f8: "\x1b[19~",
  f9: "\x1b[20~",
  f10: "\x1b[21~",
  f11: "\x1b[23~",
  f12: "\x1b[24~",
};
const ARROWS = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
// Keys sent as `CSI n ~`; with a modifier the form is `CSI n ; mods ~` (never ESC + the plain sequence, which reads as Esc).
const TILDE = {
  delete: 3,
  pageup: 5,
  pagedown: 6,
  f5: 15,
  f6: 17,
  f7: 18,
  f8: 19,
  f9: 20,
  f10: 21,
  f11: 23,
  f12: 24,
};
// A plain `ESC <char>` for these is the start of another sequence (SS3, DCS, CSI, OSC, SOS, PM, APC).
const ESC_INTRODUCERS = new Set(["O", "P", "[", "]", "X", "^", "_"]);

/** `Ctrl+X`, `Shift+Tab`, `Alt+Left`, `Enter`, `a` ... to the bytes a terminal sends. */
export function keyBytes(spec) {
  const parts = spec.split("+");
  const name = parts.pop();
  const mods = new Set(parts.map((part) => part.toLowerCase()));
  const base = name.toLowerCase();
  const shift = mods.has("shift") || mods.has("s");
  const ctrl = mods.has("ctrl") || mods.has("c");
  const alt = mods.has("alt") || mods.has("a") || mods.has("meta");
  if (spec === "+") return "+";
  const known = [...mods].filter(
    (m) => !["shift", "s", "ctrl", "c", "alt", "a", "meta"].includes(m),
  );
  if (known.length > 0) throw new E2EError(`unknown key modifier in "${spec}"`);
  if (ARROWS[base] !== undefined && (shift || ctrl || alt)) {
    const code = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
    return `\x1b[1;${code}${ARROWS[base]}`;
  }
  const modCode = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
  if (TILDE[base] !== undefined && modCode > 1) return `\x1b[${TILDE[base]};${modCode}~`;
  if (shift && base === "tab") return KEYS["s-tab"];
  if (shift && base === "enter") return KEYS["s-enter"];
  if (alt && !ctrl && base === "enter") return KEYS["a-enter"];
  // Ctrl with Shift or Alt has no legacy byte: send the Kitty keyboard protocol form, as Kitty does.
  if (ctrl && (shift || alt) && name.length === 1)
    return `\x1b[${name.toLowerCase().codePointAt(0)};${1 + (shift ? 1 : 0) + (alt ? 2 : 0) + 4}u`;
  if (ctrl && name.length === 1 && /[a-z]/iu.test(name))
    return String.fromCharCode(name.toLowerCase().charCodeAt(0) - 96);
  // Alt+Shift+<letter> has no legacy form the client tells from Alt+<letter>: Kitty's CSI u form.
  if (alt && shift && /^[a-z]$/iu.test(name)) return `\x1b[${name.toLowerCase().codePointAt(0)};4u`;
  // The driver answers `CSI ? u` with 0 (no keyboard protocol), so Alt+<char> is ESC + char, as a legacy
  // terminal sends it; only where that would read as another sequence (ESC O is SS3) is the CSI u form used.
  // Shift+<letter> is the capital letter; Alt+<letter> without Shift is the small one, as a terminal
  // sends it (ESC + capital reads as Alt+Shift since 27aa2d805).
  const letter = /^[a-z]$/iu.test(name);
  const char = letter && shift ? name.toUpperCase() : letter && alt ? name.toLowerCase() : name;
  if (alt && ESC_INTRODUCERS.has(char))
    return `\x1b[${char.toLowerCase().codePointAt(0)};${char === char.toLowerCase() ? 3 : 4}u`;
  const plain = KEYS[base] ?? (name.length === 1 ? char : undefined);
  if (plain === undefined) throw new E2EError(`unknown key "${spec}"`);
  return alt ? `\x1b${plain}` : plain;
}

/** `{text|pattern, regex?, flags?, nth?, region?: {top,bottom,left,right}, row?}`: normalized from a string/RegExp/object. */
export function normalize(target) {
  if (typeof target === "string") return { pattern: target };
  if (target instanceof RegExp)
    return { pattern: target.source, regex: true, flags: target.flags.includes("i") ? "i" : "" };
  if (target === null || typeof target !== "object")
    throw new E2EError(`bad target ${String(target)}`);
  const { text, pattern, regex, flags, nth, region, row, last, name } = target;
  const spec = { pattern: text ?? pattern, regex, flags, nth, last, name };
  if (spec.pattern instanceof RegExp) {
    spec.regex = true;
    spec.flags = spec.pattern.flags;
    spec.pattern = spec.pattern.source;
  }
  if (spec.pattern === undefined)
    throw new E2EError(`target needs text or pattern: ${JSON.stringify(target)}`);
  spec.region = row === undefined ? region : { ...region, top: row, bottom: row + 1 };
  return spec;
}

const describe = (target) => {
  const spec = normalize(target);
  const where = spec.region ? ` in ${JSON.stringify(spec.region)}` : "";
  return `${spec.regex ? `/${spec.pattern}/${spec.flags ?? ""}` : JSON.stringify(spec.pattern)}${where}`;
};

/** Speaks the driver's JSON lines over `input` (its output) and `output` (its input). */
function wireDriver({
  input,
  output,
  closed,
  cols,
  rows,
  state = { pid: 0, exited: undefined, cols, rows, lastScreen: undefined },
}) {
  const pending = new Map();
  let serial = 0;
  let gone = false;
  createInterface({ input }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.event === "spawn") state.pid = message.pid;
    else if (message.event === "exit") state.exited = message;
    else pending.get(message.id)?.(message);
  });
  const goneNow = () => {
    gone = true;
    for (const settle of pending.values()) settle({ ok: false, error: "driver exited" });
  };
  const hostGone = closed.then(goneNow);
  // A scenario past its deadline keeps running after close() ended the pipe, and a dying host
  // fails writes (EPIPE): either must fail that scenario's call, not kill the whole runner.
  output.on("error", goneNow);
  const call = (cmd, params = {}) =>
    new Promise((resolve, reject) => {
      if (gone || output.writableEnded) return reject(new E2EError("driver is gone"));
      const id = ++serial;
      pending.set(id, (message) => {
        pending.delete(id);
        if (message.ok) resolve(message.result);
        else {
          // A failed write usually means the app is gone; say how it ended.
          const end = state.exited ? ` (app exited: ${JSON.stringify(state.exited)})` : "";
          reject(new E2EError(`driver ${cmd}: ${message.error}${end}`));
        }
      });
      output.write(`${JSON.stringify({ id, cmd, ...params })}\n`);
    });
  return { call, state, hostGone };
}

/** The driver behind a piped child process (pyte screen model, no window). */
export function spawnSession({ command, cols, rows, cwd, env, cellsOnly }) {
  const args = [DRIVER, "--cols", String(cols), "--rows", String(rows), "--cwd", cwd];
  if (cellsOnly) args.push("--cells-only");
  for (const [key, value] of Object.entries(env)) args.push("--env", `${key}=${value}`);
  const host = spawn(VENV_PYTHON, [...args, "--", ...command], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { PATH: process.env.PATH },
  });
  const wired = wireDriver({
    input: host.stdout,
    output: host.stdin,
    closed: new Promise((done) => host.once("close", done)),
    cols,
    rows,
  });
  return {
    ...wired,
    hostPid: host.pid,
    end: () => host.stdin.end(),
    kill: () => host.kill("SIGKILL"),
    shot: (path) => wired.call("shot", { path }),
    resize: (width, height) => wired.call("resize", { cols: width, rows: height }),
  };
}

/**
 * The same driver inside a real Kitty window (`kitty` from lib/kitty.mjs): the window is sized, the client
 * starts in an overlay running `driver.py --mirror`, and the control connection is a unix socket.
 * Synchronous to the caller: every call waits for the window to be up.
 */
export function spawnKittySession({ kitty, command, cols, rows, cwd, env, cellsOnly }) {
  const sock = join(mkdtempSync("/private/tmp/sc-"), "c.sock");
  const state = { pid: 0, exited: undefined, cols, rows, lastScreen: undefined };
  let windowId;
  let connection;
  const ready = (async () => {
    await kitty.fit(cols, rows);
    const args = [DRIVER, "--mirror", "--control", sock, "--cwd", cwd];
    if (cellsOnly && kitty.graphics === "cells") args.push("--cells-only");
    for (const [key, value] of Object.entries(env)) args.push("--env", `${key}=${value}`);
    windowId = await kitty.launch([VENV_PYTHON, ...args, "--", ...command], { cwd });
    for (const end = Date.now() + 20000; !existsSync(sock); await sleep(50))
      if (Date.now() > end) throw new E2EError("the Kitty window never started the driver");
    connection = createConnection(sock);
    await new Promise((done, fail) => {
      connection.once("connect", done);
      connection.once("error", fail);
    });
    return wireDriver({
      input: connection,
      output: connection,
      closed: new Promise((done) => connection.once("close", done)),
      cols,
      rows,
      state,
    });
  })();
  ready.catch(() => {});
  const call = async (cmd, params = {}) => (await ready).call(cmd, params);
  const hostGone = ready.then(
    (live) => live.hostGone,
    () => {},
  );
  return {
    call,
    state,
    hostGone,
    hostPid: 0,
    end: () =>
      ready.then(
        () => connection.end(),
        () => {},
      ),
    kill: () =>
      ready.then(
        () => connection.destroy(),
        () => {},
      ),
    async shot(path) {
      await ready;
      if (kitty.top !== windowId) return call("shot", { path }); // an older session: its window is covered
      await kitty.shot(path);
    },
    async resize(width, height) {
      await ready;
      await kitty.fit(width, height);
      const end = Date.now() + 5000;
      for (;;) {
        const s = await call("screen");
        if (s.cols === width && s.rows === height) return;
        if (Date.now() > end)
          throw new E2EError(`the client never saw the ${width}x${height} resize`);
        await sleep(40);
      }
    },
    /** Kitty's own text of this session's window, or undefined once it is gone. */
    kittyText: (opts) => ready.then(() => kitty.text(windowId, opts)).catch(() => undefined),
    closeWindow: () =>
      ready.then(
        () => kitty.closeWindow(windowId),
        () => {},
      ),
  };
}

/** Process ids (other than `except`) whose command line contains `marker` or that sit in process group `pgid`. */
// Async: polled by every job sharing this process, and a synchronous ps stalls all their screen polling.
export async function processesOf(marker, pgid, except = []) {
  const { stdout: table } = await promisify(execFile)("ps", ["-axo", "pid=,pgid=,command="], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  const found = [];
  for (const line of table.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    if (match === null) continue;
    const [, pid, group, command] = match;
    if (except.includes(Number(pid)) || command.includes("driver.py")) continue;
    if ((pgid && Number(group) === pgid) || command.includes(marker))
      found.push({ pid: Number(pid), command });
  }
  return found;
}

function select(all, spec) {
  if (spec.last) return all.slice(-1);
  return spec.nth === undefined ? all : all.slice(spec.nth, spec.nth + 1);
}

const centre = (hit) => [hit.col + 1 + Math.floor((hit.width - 1) / 2), hit.row + 1];

function cellStyle(screen, col, row) {
  const runs = screen.cells[row];
  const run = runs.find(([x, length]) => col >= x && col < x + length);
  return { fg: run[2], bg: run[3], attrs: run[4], char: run[5][col - run[0]] ?? " " };
}

export function createSession(options) {
  const { command, cols = 150, rows = 44, cwd, env, marker, cellsOnly = true, kitty } = options;
  const driver =
    kitty === undefined
      ? spawnSession({ command, cols, rows, cwd, env, cellsOnly })
      : spawnKittySession({ kitty, command, cols, rows, cwd, env, cellsOnly });
  const { call, state } = driver;
  const inspectTail =
    options.inspectFile === undefined ? undefined : tailInspect(options.inspectFile);
  let closed = false;

  const failWith = async (message) => {
    const text = await call("screen").then(
      (s) => s.text.join("\n").replace(/\n+$/u, ""),
      () => "<no screen>",
    );
    throw new E2EError(`${message}\n--- screen ${state.cols}x${state.rows} ---\n${text}\n---`);
  };

  /** What kept the screen moving: each frame after `start` (the last 12), its time and the rows it changed. */
  const changes = async (start) => {
    const frames = await call("frames", { since: start - 1 });
    const out = [];
    for (let i = Math.max(1, frames.length - 12); i < frames.length; i += 1) {
      const [before, after] = [frames[i - 1], frames[i]];
      const moved = after.rows
        .map((row, y) => (row === before.rows[y] ? undefined : `  ${String(y)}: ${row.trim()}`))
        .filter((row) => row !== undefined);
      out.push(
        `frame ${String(after.seq)} +${String(Math.round(after.t - before.t))} ms`,
        ...moved.slice(0, 4),
      );
    }
    return `--- changes ---\n${out.join("\n")}`;
  };

  const poll = async (probe, { timeoutMs = 15000, intervalMs = 40 } = {}) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const value = await probe();
      if (value) return value;
      if (Date.now() >= end) return undefined;
      await sleep(intervalMs);
    }
  };

  const session = {
    state,
    get exited() {
      return state.exited;
    },
    get pid() {
      return state.pid;
    },
    get size() {
      return { cols: state.cols, rows: state.rows };
    },
    call,

    /** The live screen: `text` rows, `cursor`, `mouse` modes enabled by the app, `seq` (frame counter); `cells:true` adds style runs `[x, len, fg, bg, attrs, text]` per row. */
    screen: (opts = {}) => call("screen", opts),
    /** The screen as one string. */
    async text() {
      return (await call("screen")).text.join("\n");
    },
    /** All matches of a target on the live screen: `{row, col, width, text}` (0-based cells). */
    find: (target) => call("find", normalize(target)).then((all) => select(all, normalize(target))),

    type: (text) => call("send", { data: text }),
    press: async (...keys) => {
      for (const key of keys) {
        await call("send", { data: keyBytes(key) });
        // A lone ESC is only Esc once the client's escape window (50 ms) passes without more bytes.
        if (keyBytes(key) === "\x1b") await sleep(120);
      }
    },
    /** Bracketed paste, as a terminal sends it. */
    paste: (text) => call("send", { data: `\x1b[200~${text}\x1b[201~` }),

    /** Waits for a target to be on screen, then returns its match. */
    async locate(target, { timeoutMs, nth } = {}) {
      const spec = { ...normalize(target), ...(nth === undefined ? {} : { nth }) };
      const hit = await poll(async () => select(await call("find", spec), spec)[0], { timeoutMs });
      if (hit === undefined) await failWith(`target ${describe(target)} never appeared`);
      return hit;
    },
    async click(target, opts = {}) {
      const hit =
        typeof target === "object" && "col" in target && "row" in target && !("text" in target)
          ? { ...target, width: target.width ?? 1 }
          : await session.locate(target, opts);
      return pointer(hit, opts.button ?? 0, opts);
    },
    /**
     * Clicks a target once it has been on screen unchanged for a moment: a click that lands while the
     * layout is still settling is not what a user does (they see the button first).
     */
    async tap(target, opts = {}) {
      await session.waitFor(target);
      await session.expectStable(target, { ms: 400 });
      return session.click(target, opts);
    },
    /** Decoded OSC 52 clipboard writes the client emitted (what "copy" put on the clipboard), oldest first. */
    async clipboard() {
      const out = [];
      for (const match of (await call("tail", { bytes: 200000 })).matchAll(
        /\]52;[a-z]*;([A-Za-z0-9+/=]+)/gu,
      ))
        out.push(Buffer.from(match[1], "base64").toString("utf8"));
      return out;
    },
    async hover(target, opts = {}) {
      const hit = await session.locate(target, opts);
      return pointer(hit, 35, { ...opts, press: false });
    },
    /** `dir`: up|down; wheel events over the target. */
    async scroll(target, dir = "down", count = 1, opts = {}) {
      const hit = await session.locate(target, opts);
      const [col, row] = centre(hit);
      await mouseRequired();
      for (let i = 0; i < count; i += 1)
        await call("send", { data: `\x1b[<${dir === "up" ? 64 : 65};${col};${row}M` });
    },
    async resize(width, height) {
      const changed = state.cols !== width || state.rows !== height;
      state.cols = width;
      state.rows = height;
      const written = await driver.resize(width, height);
      // The client redraws only once it has seen the new size; a second resize before that is folded into
      // the first and leaves the screen model (which drops rows when it shrinks) out of step with the client.
      if (changed && typeof written === "number") {
        await session.waitFor(async () => (await call("state")).out > written, {
          timeoutMs: 5000,
        });
        // Any output past the reply counts above, an animation frame at the old size included: the
        // client has taken the size only once it commits a frame laid out at it.
        if (inspectTail !== undefined) {
          const sized = () => {
            const frame = inspectTail.latest();
            return frame?.cols === width && frame.rows === height;
          };
          if (!(await poll(sized)))
            await failWith(`the client never committed a frame at ${width}x${height}`);
        }
      }
    },

    /** Resolves with the matches (or the predicate's value) once the target is on screen. `target` may be a function of the screen. */
    /** `nth` picks which match must appear, as in `locate`: `{ nth: 1 }` waits for a second one. */
    async waitFor(target, { timeoutMs = 15000, intervalMs, nth } = {}) {
      const probe = await prober(nth === undefined ? target : { ...normalize(target), nth });
      const hit = await poll(probe, { timeoutMs, intervalMs });
      if (hit === undefined)
        await failWith(`timed out after ${timeoutMs} ms waiting for ${label(target)}`);
      return hit;
    },
    async waitGone(target, { timeoutMs = 15000, intervalMs } = {}) {
      const probe = await prober(target);
      const gone = await poll(async () => !(await probe()), { timeoutMs, intervalMs });
      if (!gone)
        await failWith(`timed out after ${timeoutMs} ms waiting for ${label(target)} to go away`);
    },
    /** A toast (given by its text) has timed out or been dismissed; the default wait covers the longest auto-dismiss. */
    waitToastGone: (target, { timeoutMs = 30000 } = {}) => session.waitGone(target, { timeoutMs }),
    /** Without a target: the screen stops changing for `ms`. With one: it stays on screen for the whole `ms`. */
    async expectStable(target, { ms = 600, timeoutMs = 15000 } = {}) {
      if (target !== undefined && target !== null) {
        const probe = await prober(target);
        const end = Date.now() + ms;
        while (Date.now() < end) {
          if (!(await probe()))
            await failWith(`${label(target)} did not stay on screen for ${ms} ms`);
          await sleep(40);
        }
        return;
      }
      let last = (await call("screen")).seq;
      const start = last;
      let since = Date.now();
      const end = Date.now() + timeoutMs;
      while (Date.now() - since < ms) {
        if (Date.now() > end)
          await failWith(`screen kept changing for ${timeoutMs} ms\n${await changes(start)}`);
        await sleep(40);
        const now = (await call("screen")).seq;
        if (now !== last) [last, since] = [now, Date.now()];
      }
    },

    /** A frame counter to pass to `seen` / `expectNever`. */
    mark: () => call("mark"),
    /** Whether a target appeared in any settled frame after `since` (a `mark()`); catches flashes between polls. */
    async seen(target, { since = 0 } = {}) {
      return (await call("seen", { ...normalize(target), since })) ?? undefined;
    },
    /** Runs `action`, then fails if the target showed in any frame meanwhile (a flash included). */
    async expectNever(target, action) {
      const since = await session.mark();
      await action();
      await session.expectStable(undefined, { ms: 400 });
      const hit = await session.seen(target, { since });
      if (hit)
        await failWith(
          `${describe(target)} showed on screen (frame ${hit.seq}) but must never appear`,
        );
    },

    /** `{fg, bg, attrs, char}` of the first cell of the target's match (colours: names or hex; attrs: b i u r s). */
    async styleOf(target, opts = {}) {
      const hit = await session.locate(target, opts);
      return (await cellsOf(hit))[0];
    },
    /** Style of every cell of the match. */
    async cellsOf(target, opts = {}) {
      return cellsOf(await session.locate(target, opts));
    },
    /** Style of one screen cell. */
    async styleAt(col, row) {
      return cellStyle(await call("screen", { cells: true }), col, row);
    },
    /** Whether the terminal cursor is on the match, or on its row when `row: true`. */
    async cursorOn(target, { row = false } = {}) {
      const [hit, screen] = [await session.locate(target), await call("screen")];
      const { x, y, hidden } = screen.cursor;
      return !hidden && y === hit.row && (row || (x >= hit.col && x <= hit.col + hit.width));
    },

    // ---- test ids (inspect channel, see lib/inspect.mjs) ----

    /** The newest inspect frame, or undefined while the product has written none. */
    inspectFrame: () => inspectTail?.latest(),
    /** Whether the product writes the inspect channel at all (it does only with SYPI_E2E_INSPECT and the feature merged). */
    async inspectAvailable({ timeoutMs = 4000 } = {}) {
      return (await poll(() => inspectTail?.latest(), { timeoutMs })) !== undefined;
    },
    /** The node (`{testId, role, name, bounds, state}`) once its id is on screen. */
    async waitId(id, { timeoutMs = 15000 } = {}) {
      const node = await poll(() => nodeOf(requireInspect().latest(), id), { timeoutMs });
      if (node === undefined) await failWith(idMissing(id, `never appeared (${timeoutMs} ms)`));
      return node;
    },
    /**
     * The one test id that starts with `prefix` once it is on screen: for rows whose key is data a scenario does
     * not know (a grant's selector, a catalog entry). Several matches fail with the list, so a prefix never guesses.
     */
    async waitIdPrefix(prefix, { timeoutMs = 15000 } = {}) {
      const found = () => idsOf(requireInspect().latest()).filter((id) => id.startsWith(prefix));
      const ids = await poll(() => (found().length > 0 ? found() : undefined), { timeoutMs });
      if (ids === undefined)
        await failWith(idMissing(`${prefix}*`, `never appeared (${timeoutMs} ms)`));
      if (ids.length > 1)
        await failWith(`test ids starting "${prefix}" are ambiguous: ${ids.join(", ")}`);
      return ids[0];
    },
    async waitIdGone(id, { timeoutMs = 15000 } = {}) {
      requireInspect();
      const gone = await poll(() => nodeOf(inspectTail.latest(), id) === undefined, { timeoutMs });
      if (!gone) await failWith(idMissing(id, `did not go away (${timeoutMs} ms)`));
    },
    /** Clicks the centre of the id's real bounds, once they have held still and the pointer is seen over it. */
    async clickId(id, opts = {}) {
      await usable(id, opts);
      return pointer(await aimedHit(id, opts), opts.button ?? 0, { ...opts, motion: false });
    },
    /** Taps the id like a touch screen: a press and release at its centre with no motion before them. */
    async tapId(id, opts = {}) {
      await usable(id, opts);
      return pointer(await settledHit(id, opts), opts.button ?? 0, { ...opts, motion: false });
    },
    /**
     * Clicks the id like clickId, but only while it is shown: false when it is not, or goes away while its bounds settle
     * (a card that closed on its own, or on an earlier click that the screen has not caught up with).
     */
    async clickIdIfShown(id, opts = {}) {
      const bounds = () => nodeOf(requireInspect().latest(), id)?.bounds;
      let last = bounds();
      for (let tries = 0; last !== undefined && tries < 20; tries += 1) {
        await sleep(200);
        const now = bounds();
        if (now === undefined) return false;
        const stable = JSON.stringify(now) === JSON.stringify(last);
        last = now;
        if (stable) break;
      }
      if (last === undefined) return false;
      await pointer(hitOf({ bounds: last }), opts.button ?? 0, opts);
      return true;
    },
    async hoverId(id, opts = {}) {
      return pointer(await settledHit(id, opts), 35, { ...opts, press: false });
    },
    /** The frame's focused test id must become `id`. */
    async expectFocused(id, { timeoutMs = 5000 } = {}) {
      const ok = await poll(() => requireInspect().latest()?.focused === id, { timeoutMs });
      if (!ok)
        await failWith(
          `expected test id "${id}" focused, focus is on ${JSON.stringify(inspectTail.latest()?.focused ?? null)}`,
        );
    },
    /** `{focused, selected, disabled, expanded, pressed, checked, hovered}` as the id's node reports it. */
    stateOf: async (id, opts) => (await session.waitId(id, opts)).state ?? {},
    /** `{col, row, width, height}` in cells. */
    boundsOf: async (id, opts) => (await session.waitId(id, opts)).bounds,

    /** PNG of the screen: the real window (macOS screencapture) on the Kitty backend, else rasterized cells (Kitty images are not drawn). */
    async shot(path) {
      await driver.shot(path);
      return path;
    },
    tail: (bytes = 4000) => call("tail", { bytes }),
    /** What the real Kitty window holds as text (Kitty backend only), for comparing with `screen()`. */
    kittyText: (opts) => driver.kittyText?.(opts),

    /**
     * Ctrl+C: the client must exit by itself and leave nothing of this home running except, by design,
     * the detached runtime (it outlives its last client so a relaunch reattaches); `runtimeStops: true`
     * demands that it exits too. Returns `{code, signal, ms, runtimeLingers}`.
     */
    async quit({ timeoutMs = 15000, runtimeStops = false } = {}) {
      const t0 = Date.now();
      await call("send", { data: "\x03" });
      const done = await poll(() => state.exited, { timeoutMs, intervalMs: 50 });
      if (!done) await failWith(`Ctrl+C did not exit the client within ${timeoutMs} ms`);
      const ms = Date.now() - t0;
      const runtimeLingers = await session.expectNoOrphans({ allowRuntime: !runtimeStops });
      return { code: done.code, signal: done.signal, ms, runtimeLingers };
    },
    /** Waits (grace) for every process of this home to be gone; returns whether the detached runtime is still up. */
    async expectNoOrphans({ graceMs = 6000, allowRuntime = true } = {}) {
      const except = [driver.hostPid];
      const strays = async () =>
        (await processesOf(marker, 0, except)).filter(
          (p) => !(allowRuntime && RUNTIME.test(p.command)),
        );
      const clean = await poll(async () => (await strays()).length === 0, {
        timeoutMs: graceMs,
        intervalMs: 150,
      });
      if (!clean)
        throw new E2EError(
          `orphans after exit: ${(await strays()).map((p) => `${p.pid} ${p.command}`).join("; ")}`,
        );
      return (await processesOf(marker, 0, except)).some((p) => RUNTIME.test(p.command));
    },
    /** Signal the client's process group. */
    signal: (name) => call("signal", { name }),

    /** Always safe to call: kills the whole process group and anything still carrying this home's marker. */
    async close() {
      if (closed) return;
      closed = true;
      await call("kill").catch(() => {});
      await driver.end();
      await Promise.race([driver.hostGone, sleep(3000)]);
      await driver.kill();
      await driver.closeWindow?.();
      for (const p of await processesOf(marker, 0, [process.pid])) {
        try {
          process.kill(p.pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
    },
  };

  const label = (target) =>
    typeof target === "function" ? "a screen condition" : describe(target);

  async function prober(target) {
    if (typeof target === "function")
      return async () => target(await call("screen", { cells: true }));
    const spec = normalize(target);
    return async () => select(await call("find", spec), spec)[0];
  }

  function requireInspect() {
    if (inspectTail === undefined)
      throw new E2EError("this session was launched without an inspect channel");
    return inspectTail;
  }

  const idMissing = (id, what) => {
    const frame = requireInspect().latest();
    return `test id "${id}" ${what}; ids present: ${
      frame === undefined
        ? "(no inspect frame was ever written)"
        : idsOf(frame).join(", ") || "(none)"
    }`;
  };

  /** The id's hit once its bounds are identical on two reads 200 ms apart (a click into a settling layout is not a user's). */
  /** A press on a disabled control (a button that reads "Working…") is ignored, so a click waits as a person would. */
  async function usable(id, { timeoutMs = 15000 } = {}) {
    await session.waitId(id, { timeoutMs });
    const ok = await poll(() => nodeOf(requireInspect().latest(), id)?.state?.disabled !== true, {
      timeoutMs,
    });
    if (!ok) await failWith(`test id "${id}" stayed disabled for ${timeoutMs} ms`);
  }

  /** The id's node once it has bounds: a row scrolled out of its list is in the tree but nobody can press it. */
  async function placed(id, { timeoutMs = 15000 } = {}) {
    await session.waitId(id, { timeoutMs });
    const node = await poll(
      () => {
        const found = nodeOf(requireInspect().latest(), id);
        return found?.bounds ? found : undefined;
      },
      { timeoutMs },
    );
    if (node === undefined) await failWith(idMissing(id, `stayed off screen (${timeoutMs} ms)`));
    return node;
  }

  async function settledHit(id, opts) {
    let node = await placed(id, opts);
    for (let tries = 0; tries < 20; tries += 1) {
      await sleep(200);
      const again = await placed(id, opts);
      const stable = JSON.stringify(again.bounds) === JSON.stringify(node.bounds);
      node = again;
      if (stable) break;
    }
    return hitOf(node);
  }

  /**
   * Moves the pointer onto the id and returns its hit once a newer frame shows the id hovered where it was
   * aimed. The inspect frame trails the screen, which the press is hit-tested against: bounds that held
   * still can be a frame old. Hover comes from the screen's own hit test, so the pointer first steps off the
   * aim (a hover left over from an earlier press proves nothing) and the id must then be hovered, at the
   * aim, in a frame that came after the step off. Not so: aim again at fresh bounds. A target nothing can
   * hover (one under a scrim) is clicked where it last settled.
   */
  async function aimedHit(id, opts) {
    let hit;
    for (let aim = 0; aim < 5; aim += 1) {
      hit = await settledHit(id, opts);
      const aside = {
        col: hit.col > 0 ? hit.col - 1 : hit.col + hit.width,
        row: hit.row,
        width: 1,
      };
      await pointer(aside, 0, { press: false });
      const off = requireInspect().latest()?.seq ?? -1;
      await pointer(hit, 0, { press: false });
      const aimed = JSON.stringify(hit);
      const over = () => {
        const frame = requireInspect().latest();
        const node = nodeOf(frame, id);
        return (
          frame.seq > off &&
          node?.state?.hovered === true &&
          node.bounds !== null &&
          JSON.stringify(hitOf(node)) === aimed
        );
      };
      if (await poll(over, { timeoutMs: 1000 })) return hit;
    }
    return hit;
  }

  /** The app turns mouse reporting on just after its first frame (pointer input stays fenced until then), so wait for it. */
  async function mouseRequired() {
    let { mouse } = await call("screen");
    if (sgrMouse(mouse)) return;
    const on = await poll(async () => {
      ({ mouse } = await call("screen"));
      return sgrMouse(mouse);
    });
    if (!on)
      throw new E2EError(
        `the app has not enabled SGR mouse reporting (modes: ${mouse.join(",") || "none"})`,
      );
  }

  /** Motion to the cell first (a terminal reports it; a touch screen does not), then press+release at the centre. */
  async function pointer(hit, button, { press = true, motion = true } = {}) {
    await mouseRequired();
    const [col, row] = centre(hit);
    if (motion) await call("send", { data: `\x1b[<35;${col};${row}M` });
    if (press) {
      await call("send", { data: `\x1b[<${button};${col};${row}M` });
      await sleep(30); // a real click holds the button for a moment
      await call("send", { data: `\x1b[<${button};${col};${row}m` });
    }
    return hit;
  }

  async function cellsOf(hit) {
    const screen = await call("screen", { cells: true });
    return Array.from({ length: hit.width }, (_, i) => cellStyle(screen, hit.col + i, hit.row));
  }

  return session;
}
