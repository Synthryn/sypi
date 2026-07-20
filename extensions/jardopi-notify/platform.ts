/**
 * jardopi-notify/platform — pure builders for native desktop-banner commands.
 *
 * Every function here is a pure transform from a {@link Notification} to the
 * argv the extension will later hand to `pi.exec` (argv array, NEVER a shell
 * string), so tests assert the exact command without spawning anything and the
 * shell is never involved. Dynamic text (the project name) is sanitized to a
 * single control-char-free line first, and the two paths that must embed text
 * inside a script string (macOS `osascript`, Windows PowerShell) escape it for
 * that specific quoting context. Notification copy is a short static summary —
 * a duration and the project dir name — never raw model output.
 */

/** The platforms with a native banner path; anything else yields no candidates. */
export type Platform = "darwin" | "linux" | "win32";

/** A resolved, ready-to-spawn command as an argv array (no shell). */
export interface NotifyCommand {
  command: string;
  args: string[];
}

/** The sanitized content of one banner. */
export interface Notification {
  title: string;
  body: string;
  /** tmux pane id (e.g. "%3") when running inside tmux, for click-to-focus. */
  tmuxPane?: string;
}

/** A tmux pane id is a short, safe token; reject anything else before it reaches a command. */
const SAFE_PANE = /^%?[A-Za-z0-9_-]{1,32}$/;

/**
 * Collapse to a single line: drop control characters (incl. CR/LF, which would
 * otherwise inject headers or extra AppleScript lines), squeeze whitespace, and
 * clamp length. Applied to every dynamic component before it enters a command.
 * A codepoint scan (not a control-char regex) keeps the source free of literal
 * control bytes.
 */
export function sanitizeLine(text: string, max = 200): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    // C0 controls, DEL, and C1 controls (incl. CR/LF, the header/AppleScript
    // injection vectors) become a space; everything else passes through.
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Escape a string for embedding inside an AppleScript double-quoted literal. */
export function appleScriptEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Escape a string for embedding inside a PowerShell single-quoted literal. */
export function powershellEscape(text: string): string {
  return text.replace(/'/g, "''");
}

/** The macOS `osascript` fallback: one `-e` AppleScript line, both fields escaped. */
function osascriptCommand(n: Notification): NotifyCommand {
  const body = appleScriptEscape(n.body);
  const title = appleScriptEscape(n.title);
  return {
    command: "osascript",
    args: ["-e", `display notification "${body}" with title "${title}"`],
  };
}

/** The preferred macOS path: `terminal-notifier` (argv, click-to-focus via -execute). */
function terminalNotifierCommand(n: Notification): NotifyCommand {
  const args = ["-title", n.title, "-message", n.body, "-group", "jardopi"];
  if (n.tmuxPane !== undefined && SAFE_PANE.test(n.tmuxPane)) {
    // Clicking the banner selects the originating tmux window/pane. The pane id
    // is validated above, so this shell fragment carries no injectable input.
    args.push("-execute", `tmux select-window -t ${n.tmuxPane}`);
  }
  return { command: "terminal-notifier", args };
}

/** A no-dependency Windows 10/11 toast via WinRT in PowerShell; single-quoted, escaped. */
function powershellToastCommand(n: Notification): NotifyCommand {
  const title = powershellEscape(n.title);
  const body = powershellEscape(n.body);
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]>$null",
    "$tpl=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
    "$tx=$tpl.GetElementsByTagName('text')",
    `$tx.Item(0).AppendChild($tpl.CreateTextNode('${title}'))>$null`,
    `$tx.Item(1).AppendChild($tpl.CreateTextNode('${body}'))>$null`,
    "$toast=[Windows.UI.Notifications.ToastNotification]::new($tpl)",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Pi').Show($toast)",
  ].join("\n");
  return {
    command: "powershell",
    args: ["-NoProfile", "-NonInteractive", "-Command", script],
  };
}

/**
 * The ordered banner candidates for a platform. The caller tries each in turn
 * and stops at the first that spawns and exits zero, so a missing tool (e.g.
 * `terminal-notifier` not installed) degrades to the next without erroring the
 * turn. An unknown platform yields no candidates (silent, never a throw).
 */
export function localNotifyCandidates(platform: string, n: Notification): NotifyCommand[] {
  switch (platform) {
    case "darwin":
      return [terminalNotifierCommand(n), osascriptCommand(n)];
    case "linux":
      return [{ command: "notify-send", args: [n.title, n.body] }];
    case "win32":
      return [powershellToastCommand(n)];
    default:
      return [];
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Human-readable turn duration: `45s`, `3m05s`, `1h04m`. */
export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  if (totalSec < 3600) {
    return `${Math.floor(totalSec / 60)}m${pad2(totalSec % 60)}s`;
  }
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  return `${hours}h${pad2(minutes)}m`;
}

/** The pane id when running inside tmux, else undefined. */
export function tmuxPaneOf(env: Record<string, string | undefined>): string | undefined {
  if (env["TMUX"] === undefined || env["TMUX"] === "") return undefined;
  const pane = env["TMUX_PANE"];
  return pane !== undefined && pane !== "" ? pane : undefined;
}
