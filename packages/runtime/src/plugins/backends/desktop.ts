import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";
import { runOwnedCommand } from "../../commands/process-runner.ts";
import {
  EffectCancellation,
  EffectFailure,
  EffectRefusal,
  type EffectBackend,
} from "../effects.ts";
import { realPath } from "../../../../protocol/src/real-path.ts";

const APPLESCRIPT = `on run argv
  display notification (item 2 of argv) with title (item 1 of argv)
end run`;

/** Trusted runtime inputs only; never populated from plugin effect arguments. */
interface DesktopBackendOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly osascriptPath?: string;
}

function executable(path: string): string | undefined {
  try {
    const resolved = realPath(path);
    if (!statSync(resolved).isFile()) return undefined;
    accessSync(resolved, constants.X_OK);
    return resolved;
  } catch {
    return undefined;
  }
}

// gdbus parses GVariant text, so strings need their own quoting even without a shell.
function variantString(value: string): string {
  return `'${value.replace(
    /[\\'\n\r\t]/gu,
    (char) => ({ "\\": "\\\\", "'": "\\'", "\n": "\\n", "\r": "\\r", "\t": "\\t" })[char] ?? char,
  )}'`;
}

export function createDesktopBackend(options: DesktopBackendOptions = {}): EffectBackend {
  const platform = options.platform ?? process.platform;
  const sourceEnv = { ...(options.env ?? process.env) };
  const capMs = 5000;
  return {
    capMs,
    async prepare(effect, context) {
      if (effect.kind !== "desktop.submit") throw new EffectRefusal("unavailable");
      let command: string | undefined;
      let argv: string[];
      const env: Record<string, string> = {};
      if (platform === "darwin") {
        command = executable(options.osascriptPath ?? "/usr/bin/osascript");
        argv = ["-e", APPLESCRIPT, "--", effect.title, effect.body];
      } else if (platform === "linux") {
        if (!sourceEnv["DBUS_SESSION_BUS_ADDRESS"]) throw new EffectRefusal("unavailable");
        for (const key of [
          "DBUS_SESSION_BUS_ADDRESS",
          "DISPLAY",
          "WAYLAND_DISPLAY",
          "XDG_RUNTIME_DIR",
        ])
          if (sourceEnv[key]) env[key] = sourceEnv[key];
        const find = (name: string) =>
          (sourceEnv["PATH"] ?? "/usr/bin:/bin")
            .split(":")
            .filter(isAbsolute)
            .map((directory) => executable(join(directory, name)))
            .find((path) => path !== undefined);
        command = find("notify-send");
        if (command) {
          argv = ["--", effect.title, effect.body];
        } else {
          command = find("gdbus");
          argv = [
            "call",
            "--session",
            "--dest",
            "org.freedesktop.Notifications",
            "--object-path",
            "/org/freedesktop/Notifications",
            "--method",
            "org.freedesktop.Notifications.Notify",
            variantString("SyPi"),
            "0",
            variantString(""),
            variantString(effect.title),
            variantString(effect.body),
            "[]",
            "{}",
            "-1",
          ];
        }
      } else {
        throw new EffectRefusal("unavailable");
      }
      if (!command) throw new EffectRefusal("unavailable");
      const selected = command;
      let cleanupIncomplete = false;
      return {
        async dispatch() {
          if (context.signal.aborted) throw new EffectCancellation("cancelled");
          const remaining = Math.floor(Math.min(capMs, context.deadline - performance.now()));
          if (remaining < 1) throw new EffectRefusal("deadline-exceeded");
          context.assertCurrent();
          const result = await runOwnedCommand({
            executable: selected,
            argv,
            cwd: realPath("/"),
            env,
            signal: context.signal,
            deadlineMs: remaining,
            maxStdoutBytes: 1024,
            maxStderrBytes: 1024,
          });
          if (result.cleanup.status === "not_started") {
            if (result.status === "cancelled") throw new EffectCancellation("cancelled");
            throw new EffectFailure({ effects: "none", reason: "desktop-not-started" });
          }
          cleanupIncomplete = result.cleanup.status !== "complete";
          if (cleanupIncomplete) throw new Error("desktop-cleanup-incomplete");
          if (result.status === "exited" && result.exitCode === 0 && result.signal === null)
            return { status: "submitted" };
          // A utility can report failure after contacting the desktop service.
          throw new Error("desktop-submission-unconfirmed");
        },
        release() {
          if (cleanupIncomplete) throw new Error("desktop-cleanup-incomplete");
        },
      };
    },
  };
}
