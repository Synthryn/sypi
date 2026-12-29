import { execFile } from "node:child_process";
import type { SytuiNotify } from "@synthryn/sytui";
import type { NotificationsConfig } from "../../config/domains/notifications.ts";
import type { Channel, Notice } from "./notifier.ts";

/** Sends the notice through the terminal (OSC 9/99/777 as the terminal reads, wrapped for tmux). */
export const terminalChannel =
  (notify: () => SytuiNotify | undefined): Channel =>
  async (notice) => {
    const send = notify();
    if (send === undefined) return;
    const receipt = await send({
      title: notice.title,
      body: notice.body,
      urgency: notice.event === "error" ? "critical" : "normal",
      ...(notice.evenFocused === true ? { always: true } : {}),
    });
    if (receipt.emitted) return true;
    // Withheld because the window has the focus counts too: the person is looking at it.
    // Published SyTUI does not list "focused" among its reasons yet; newer builds send it.
    const reason: string = receipt.reason;
    return reason === "focused";
  };

type Exec = (file: string, args: readonly string[]) => void;
const run: Exec = (file, args) => {
  execFile(file, [...args], () => undefined);
};

const appleScriptString = (text: string): string =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** The operating system's own notification: osascript on macOS, notify-send on Linux, none elsewhere. */
export function nativeChannel(
  platform: NodeJS.Platform = process.platform,
  exec: Exec = run,
): Channel | undefined {
  if (platform === "darwin") {
    return (notice) =>
      exec("osascript", [
        "-e",
        `display notification ${appleScriptString(notice.body)} with title ${appleScriptString(notice.title)}`,
      ]);
  }
  if (platform === "linux") {
    return (notice) => exec("notify-send", ["--", notice.title, notice.body]);
  }
  return undefined;
}

/** The terminal's own bell: one byte, so it can land anywhere between a frame's sequences. */
export const bellChannel =
  (write: (text: string) => void): Channel =>
  () =>
    write("\x07");

export interface NtfyRequest {
  readonly url: string;
  readonly init: {
    readonly method: "POST";
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  };
}

/**
 * The ntfy publish request: JSON to the server root with the topic in the body (so titles of any
 * script survive), a bearer token only when one is configured. Carries the notice text and nothing else.
 */
export function ntfyRequest(
  notice: Notice,
  settings: NotificationsConfig["ntfy"],
  token: string | undefined,
): NtfyRequest | undefined {
  if (settings.url === "") return undefined;
  const url = new URL(settings.url);
  const topic = url.pathname.replaceAll("/", "");
  const priority = ["min", "low", "default", "high", "max"].indexOf(settings.priority) + 1;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== undefined && token !== "") headers["authorization"] = `Bearer ${token}`;
  return {
    url: url.origin,
    init: {
      method: "POST",
      headers,
      body: JSON.stringify({ topic, title: notice.title, message: notice.body, priority }),
    },
  };
}

export function ntfyChannel(deps: {
  readonly settings: () => NotificationsConfig["ntfy"];
  readonly env: () => Readonly<Record<string, string | undefined>>;
  readonly send?: (url: string, init: NtfyRequest["init"]) => Promise<unknown>;
}): Channel {
  const send = deps.send ?? ((url, init) => fetch(url, init));
  return async (notice) => {
    const settings = deps.settings();
    const request = ntfyRequest(notice, settings, deps.env()[settings.tokenEnv]);
    if (request !== undefined) await send(request.url, request.init);
  };
}
