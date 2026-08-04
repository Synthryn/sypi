/** Pure argv builders for local desktop notification tools. */

const SAFE_PANE = /^%?[A-Za-z0-9_-]{1,32}$/u;

export function sanitizeLine(text, max = 200) {
  let out = "";
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : character;
  }
  return out.replace(/\s+/gu, " ").trim().slice(0, max);
}

function appleScriptEscape(text) {
  return text.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
}

function powerShellEscape(text) {
  return text.replace(/'/gu, "''");
}

function terminalNotifier(notification) {
  const args = ["-title", notification.title, "-message", notification.body, "-group", "sypi"];
  if (notification.tmuxPane !== undefined && SAFE_PANE.test(notification.tmuxPane)) {
    args.push("-execute", `tmux select-window -t ${notification.tmuxPane}`);
  }
  return { command: "terminal-notifier", args };
}

function appleScript(notification) {
  return {
    command: "osascript",
    args: [
      "-e",
      `display notification "${appleScriptEscape(notification.body)}" with title "${appleScriptEscape(notification.title)}"`,
    ],
  };
}

function powerShell(notification) {
  const title = powerShellEscape(notification.title);
  const body = powerShellEscape(notification.body);
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]>$null",
    "$tpl=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
    "$tx=$tpl.GetElementsByTagName('text')",
    `$tx.Item(0).AppendChild($tpl.CreateTextNode('${title}'))>$null`,
    `$tx.Item(1).AppendChild($tpl.CreateTextNode('${body}'))>$null`,
    "$toast=[Windows.UI.Notifications.ToastNotification]::new($tpl)",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('SyPi').Show($toast)",
  ].join("\n");
  return { command: "powershell", args: ["-NoProfile", "-NonInteractive", "-Command", script] };
}

export function localNotifyCandidates(platform, notification) {
  if (platform === "darwin") return [terminalNotifier(notification), appleScript(notification)];
  if (platform === "linux")
    return [{ command: "notify-send", args: [notification.title, notification.body] }];
  if (platform === "win32") return [powerShell(notification)];
  return [];
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

export function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m${pad2(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h${pad2(Math.floor((seconds % 3600) / 60))}m`;
}
