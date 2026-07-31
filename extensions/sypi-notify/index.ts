/**
 * sypi-notify: a native desktop banner when a long turn finishes.
 *
 * `turn_start` records when the turn began; `turn_end` measures elapsed time
 * and, only past the profile's `notify.minSeconds` threshold, fires a banner.
 *
 * Cross-platform via `pi.exec` with an argv array (never a shell string):
 * macOS `terminal-notifier` (falling back to `osascript`), Linux `notify-send`,
 * Windows a PowerShell WinRT toast. Inside tmux the macOS banner wires
 * click-to-focus back to the pane. A missing tool degrades to the next
 * candidate and, failing all, stays silent. Phone-push is deliberately not
 * supported: local delivery needs no external account or credential.
 */
import { basename } from "node:path";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { type NotifyConfig, type OnBadKey, readNotifyConfig } from "./config.ts";
import {
  formatDuration,
  localNotifyCandidates,
  type Notification,
  sanitizeLine,
  tmuxPaneOf,
} from "./platform.ts";

/** The `pi.exec` surface this extension needs (argv only; result exit code). */
export type ExecLike = (
  command: string,
  args: readonly string[],
  options?: { timeout?: number },
) => Promise<{ code: number }>;

/** Injection seams so the extension is driven deterministically in tests. */
export interface NotifyDeps {
  /** Spawn a banner command; defaults to `pi.exec`. */
  exec?: ExecLike;
  /** Current time in ms; defaults to `Date.now`. */
  now?: () => number;
  /** Host platform; defaults to `process.platform`. */
  platform?: string;
  /** Environment (for `$TMUX`/`$TMUX_PANE`); defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Read the notify config for a cwd; defaults to the profile reader. */
  readConfig?: (cwd: string, onBadKey?: OnBadKey, projectTrusted?: boolean) => NotifyConfig;
}

/** Wall-clock ceiling for a banner command; a stuck notifier never holds a turn. */
const EXEC_TIMEOUT_MS = 5000;

/** Assemble the short, sanitized banner for a finished turn; never model output. */
export function buildNotification(
  cwd: string,
  elapsedMs: number,
  env: Record<string, string | undefined>,
): Notification {
  const project = sanitizeLine(basename(cwd), 60) || "session";
  const notification: Notification = {
    title: "Pi turn finished",
    body: `${project} - ${formatDuration(elapsedMs)}`,
  };
  const pane = tmuxPaneOf(env);
  if (pane !== undefined) notification.tmuxPane = pane;
  return notification;
}

/** Try each platform banner candidate in order; stop at the first that fires. */
async function deliverLocal(
  exec: ExecLike,
  platform: string,
  notification: Notification,
): Promise<void> {
  for (const candidate of localNotifyCandidates(platform, notification)) {
    try {
      const result = await exec(candidate.command, candidate.args, { timeout: EXEC_TIMEOUT_MS });
      if (result.code === 0) return;
    } catch {
      // Binary not spawnable (e.g. terminal-notifier not installed); try the next.
    }
  }
}

/**
 * Wire notify onto `pi`. Every external dependency (exec, fetch, the clock,
 * platform, env, config) is injectable; the defaults are the real ones.
 */
export function registerNotify(pi: ExtensionAPI, deps: NotifyDeps = {}): void {
  const exec: ExecLike =
    deps.exec ?? ((command, args, options) => pi.exec(command, [...args], options));
  const now = deps.now ?? ((): number => Date.now());
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const readConfig = deps.readConfig ?? readNotifyConfig;

  /** turnIndex -> start time (ms). Deleted on the matching turn_end. */
  const startedAt = new Map<number, number>();

  pi.on("turn_start", (event) => {
    startedAt.set(event.turnIndex, now());
  });

  pi.on("turn_end", async (event, ctx) => {
    const startMs = startedAt.get(event.turnIndex);
    startedAt.delete(event.turnIndex);
    // Only the interactive session notifies; never a headless subagent.
    if (!ctx.hasUI) return;
    if (startMs === undefined) return; // no paired turn_start, cannot measure.

    // A mistyped profile key falls back to its default AND warns the user once.
    const config = readConfig(
      ctx.cwd,
      (message) => ctx.ui.notify(message, "warning"),
      ctx.isProjectTrusted(),
    );
    if (!config.enabled) return;
    const elapsedMs = now() - startMs;
    if (elapsedMs < config.minSeconds * 1000) return; // short turn, stay silent.

    const notification = buildNotification(ctx.cwd, elapsedMs, env);
    try {
      await deliverLocal(exec, platform, notification);
    } catch {
      // A notification is best-effort and must never error the turn.
    }
  });
}

export default function (pi: ExtensionAPI): void {
  registerNotify(pi);
}
