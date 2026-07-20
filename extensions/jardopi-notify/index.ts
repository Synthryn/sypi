/**
 * jardopi-notify — a native desktop banner when a long turn finishes (T-244).
 *
 * You tab away during a long run — a build, a test sweep, a night batch — and
 * want a ping when control comes back. This wires two Pi hook seams:
 *   - `turn_start` records when the turn began (an injected clock),
 *   - `turn_end` measures the elapsed time and, only past the profile's
 *     `notify.minSeconds` threshold, fires a banner. Short interactive turns
 *     stay silent; only turns that ran long enough to matter notify.
 *
 * The banner is cross-platform and shells out to whatever the OS ships, via
 * `pi.exec` with an argv array (never a shell string): macOS `terminal-notifier`
 * (falling back to `osascript`), Linux `notify-send`, Windows a PowerShell WinRT
 * toast. Inside tmux the macOS banner wires click-to-focus back to the pane. A
 * missing tool degrades to the next candidate and, failing all, stays silent —
 * a notification never errors the turn. An OPTIONAL ntfy phone-push (a single
 * HTTPS POST) rides along only when the profile turns it on; the default is a
 * local banner and nothing else.
 *
 * No LLM, no model-facing tool, no new command — every switch is a profile
 * setting. L1: imports only jardopi-core. L3: no state outside `~/.pi` (config
 * lives in the profile; turn timings are in-memory, per session).
 */
import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  type NotifyConfig,
  type OnBadKey,
  readLegacyNtfyToken,
  readNotifyConfig,
  stripNtfyToken,
} from "./config.ts";
import { type FetchLike, sendNtfy } from "./ntfy.ts";
import { keyringTokenStore, type TokenStore } from "./secrets.ts";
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
  /** POST an ntfy push; defaults to the global `fetch`. */
  fetchImpl?: FetchLike;
  /** Current time in ms; defaults to `Date.now`. */
  now?: () => number;
  /** Host platform; defaults to `process.platform`. */
  platform?: string;
  /** Environment (for `$TMUX`/`$TMUX_PANE`); defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Read the notify config for a cwd; defaults to the profile reader. */
  readConfig?: (cwd: string, onBadKey?: OnBadKey) => NotifyConfig;
  /** The keyring-backed ntfy token store; defaults to the real OS keyring. */
  tokenStore?: TokenStore;
}

/**
 * Resolve the ntfy bearer token for a push, keyring-first (T-276). The keyring is
 * the source of truth; a legacy plaintext `notify.ntfy.token` still in the profile
 * is migrated into the keyring once (then stripped from the profile) and used. A
 * store the keyring cannot write leaves the profile copy in place and yields
 * undefined — the caller skips the push. Never throws (the store swallows read
 * errors; a write error is caught here).
 */
async function resolveNtfyToken(store: TokenStore, cwd: string): Promise<string | undefined> {
  const existing = await store.get();
  if (existing !== undefined && existing !== "") return existing;
  const legacy = readLegacyNtfyToken(cwd);
  if (legacy === undefined) return undefined;
  try {
    await store.set(legacy);
  } catch {
    // Keyring unwritable (headless/locked) — keep the profile's copy for a later
    // interactive session and skip the push this turn without erroring.
    return undefined;
  }
  stripNtfyToken(cwd);
  return legacy;
}

/** Wall-clock ceiling for a banner command; a stuck notifier never holds a turn. */
const EXEC_TIMEOUT_MS = 5000;

/** Assemble the short, sanitized banner for a finished turn — never model output. */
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
      // Binary not spawnable (e.g. terminal-notifier not installed) — try the next.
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
  const fetchImpl: FetchLike =
    deps.fetchImpl ??
    (async (input, init) => {
      const response = await fetch(input, init);
      return { ok: response.ok, status: response.status };
    });
  const now = deps.now ?? ((): number => Date.now());
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const readConfig = deps.readConfig ?? readNotifyConfig;
  const tokenStore = deps.tokenStore ?? keyringTokenStore();

  /** turnIndex -> start time (ms). Deleted on the matching turn_end. */
  const startedAt = new Map<number, number>();

  /** ntfy is enabled but no token is stored — warn once per session, then stay quiet. */
  let warnedMissingToken = false;

  pi.on("turn_start", (event) => {
    startedAt.set(event.turnIndex, now());
  });

  pi.on("turn_end", async (event, ctx) => {
    const startMs = startedAt.get(event.turnIndex);
    startedAt.delete(event.turnIndex);
    // Only the interactive session notifies — never a headless subagent.
    if (!ctx.hasUI) return;
    if (startMs === undefined) return; // no paired turn_start — cannot measure.

    // A mistyped profile key falls back to its default AND warns the user once.
    const config = readConfig(ctx.cwd, (message) => ctx.ui.notify(message, "warning"));
    if (!config.enabled) return;
    const elapsedMs = now() - startMs;
    if (elapsedMs < config.minSeconds * 1000) return; // short turn — stay silent.

    const notification = buildNotification(ctx.cwd, elapsedMs, env);
    try {
      await deliverLocal(exec, platform, notification);
      if (config.ntfy.enabled) {
        const token = await resolveNtfyToken(tokenStore, ctx.cwd);
        if (token === undefined) {
          if (!warnedMissingToken) {
            warnedMissingToken = true;
            ctx.ui.notify(
              "ntfy push is enabled but no bearer token is stored in the OS keyring — " +
                "skipping the push. Set notify.ntfy.token in your profile once and it " +
                "will be migrated into the keyring.",
              "warning",
            );
          }
        } else {
          await sendNtfy(config.ntfy, notification, fetchImpl, token);
        }
      }
    } catch {
      // A notification is best-effort and must never error the turn.
    }
  });
}

export default function (pi: ExtensionAPI): void {
  registerNotify(pi);
}
