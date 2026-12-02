// A real Kitty OS window for the run: sessions start inside it as overlay windows (a fresh client per scenario),
// the window is resized per scenario, and screenshots are macOS `screencapture` of that window.
// Remote control: `kitty @ --to unix:<sock> ...`. Nothing here emulates a terminal.
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const KITTY_BINARIES = ["/opt/homebrew/bin/kitty", "/Applications/kitty.app/Contents/MacOS/kitty"];

export function findKitty() {
  for (const dir of (process.env.PATH ?? "").split(":"))
    if (dir && existsSync(join(dir, "kitty"))) return join(dir, "kitty");
  return KITTY_BINARIES.find((path) => existsSync(path));
}

/** Whether the macOS session is locked (a screenshot would show the lock screen). */
export function screenLocked() {
  try {
    const plist = execFileSync("ioreg", ["-n", "Root", "-d1", "-a"], {
      encoding: "utf8",
      maxBuffer: 1 << 24,
    });
    return /CGSSessionScreenIsLocked<\/key>\s*<true\/>/u.test(plist);
  } catch {
    return false;
  }
}

/** `{name: "kitty"|"pyte", reason}` for `--backend kitty|pyte|auto`. Only `auto` falls back, and says why. */
export function resolveBackend(requested) {
  if (requested === "pyte") return { name: "pyte", reason: "requested" };
  const missing =
    process.platform !== "darwin"
      ? "kitty window screenshots need macOS"
      : findKitty() === undefined
        ? "kitty is not installed"
        : undefined;
  if (missing !== undefined) {
    if (requested === "kitty") throw new Error(`--backend kitty: ${missing}`);
    return { name: "pyte", reason: missing };
  }
  if (screenLocked()) {
    if (requested === "kitty")
      return {
        name: "kitty",
        reason: "requested (screen is locked: screenshots will show the lock screen)",
      };
    return { name: "pyte", reason: "screen is locked (a real window cannot be captured)" };
  }
  return { name: "kitty", reason: requested === "kitty" ? "requested" : "screen unlocked" };
}

/** Starts the run's Kitty instance (one OS window). `stop()` quits it. */
export async function startKitty({ title = "sypi-e2e", graphics = "cells" } = {}) {
  const dir = mkdtempSync("/private/tmp/sk-");
  const sock = join(dir, "k.sock");
  const proc = spawn(
    findKitty(),
    [
      "--single-instance=no",
      "--config=NONE",
      "-o",
      "allow_remote_control=yes",
      "-o",
      "tab_bar_style=hidden",
      "-o",
      "confirm_os_window_close=0",
      "-o",
      "remember_window_size=no",
      "--listen-on",
      `unix:${sock}`,
      "--title",
      title,
      "sleep",
      "86400",
    ],
    { stdio: "ignore" },
  );
  let dead = false;
  const exited = new Promise((done) =>
    proc.once("exit", () => {
      dead = true;
      done();
    }),
  );
  const ctl = async (...args) =>
    (await exec(findKitty(), ["@", "--to", `unix:${sock}`, ...args], { maxBuffer: 1 << 24 }))
      .stdout;
  const layout = async () => {
    const os = JSON.parse(await ctl("ls"))[0];
    const window = os.tabs[0].windows.find((w) => w.id === base) ?? os.tabs[0].windows[0];
    return { platformId: os.platform_window_id, columns: window.columns, lines: window.lines };
  };
  let base = 1;
  for (const end = Date.now() + 20000; ; await sleep(150)) {
    if (dead) throw new Error("kitty exited during startup");
    if (existsSync(sock)) {
      try {
        base = JSON.parse(await ctl("ls"))[0].tabs[0].windows[0].id;
        break;
      } catch {
        // not listening yet
      }
    }
    if (Date.now() > end) {
      proc.kill();
      throw new Error("kitty did not come up (remote control socket never answered)");
    }
  }

  const kitty = {
    sock,
    /** "cells": Kitty graphics commands are withheld, the client draws cells (text assertions work). "native": the client gets the real raster route (only test ids and screenshots can assert). */
    graphics,
    /** Window id of the newest overlay: the one a screenshot of the OS window shows. */
    top: undefined,
    /** Resizes the OS window so the terminal grid is exactly `cols` x `rows` cells. */
    async fit(cols, rows) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const now = await layout();
        if (now.columns === cols && now.lines === rows) return;
        const absolute = attempt === 0;
        await ctl(
          "resize-os-window",
          "--action=resize",
          "--unit=cells",
          ...(absolute ? [] : ["--incremental"]),
          `--width=${absolute ? cols : cols - now.columns}`,
          `--height=${absolute ? rows : rows - now.lines}`,
        );
        await sleep(250);
      }
      const now = await layout();
      if (now.columns !== cols || now.lines !== rows)
        throw new Error(
          `could not size the Kitty window to ${cols}x${rows} (it is ${now.columns}x${now.lines}; larger than the display?)`,
        );
    },
    /** Starts `command` in a new overlay over the base window; returns its window id. */
    async launch(command, { cwd }) {
      const id = (
        await ctl("launch", "--type=overlay", `--match=id:${base}`, `--cwd=${cwd}`, ...command)
      ).trim();
      kitty.top = Number(id);
      return kitty.top;
    },
    async closeWindow(id) {
      await ctl("close-window", `--match=id:${id}`).catch(() => {});
    },
    /** Kitty's own text of a window (`ansi` keeps colours): what the real terminal holds, to compare with the driver's screen. */
    async text(id, { ansi = false } = {}) {
      return ctl("get-text", `--match=id:${id}`, "--extent=screen", ...(ansi ? ["--ansi"] : []));
    },
    /** PNG of the real window via macOS screencapture. */
    async shot(path) {
      const { platformId } = await layout();
      await exec("screencapture", ["-x", "-o", "-l", String(platformId), path]);
      if (!existsSync(path)) throw new Error("screencapture wrote nothing");
      return path;
    },
    async stop() {
      if (!dead) proc.kill("SIGTERM");
      await Promise.race([exited, sleep(3000)]);
      if (!dead) proc.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return kitty;
}
