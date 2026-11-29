import { encodedLength, MAX_FORM, SlackError, type Slack } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Channel } from "./models.ts";
import { label, str, type Args } from "./tools.ts";

/** A message the user must approve before anything is sent: exactly what and exactly where. */
export interface Staged {
  readonly action: string;
  readonly channel: Channel;
  readonly thread: string | undefined;
  /** The text as Slack will receive it. */
  readonly text: string;
  readonly target: string;
}
/** The longest message the plugin sends; Slack truncates far longer ones, and the card must show all of it. */
export const MAX_TEXT = 3000;
const THREAD = /^[0-9]{1,10}\.[0-9]{1,6}$/u;
const FENCE = "```";

/** A code block as Slack draws it; a fence inside the code is broken with a zero-width space so it cannot end the block. */
export const fenced = (code: string): string =>
  `${FENCE}\n${code.replaceAll(FENCE, "``\u200b`").replace(/\n+$/u, "")}\n${FENCE}`;

export async function describePost(args: Args, api: Slack, config: Configuration): Promise<Staged> {
  const body = str(args, "text") ?? "";
  const code = str(args, "code");
  const text = [body.trim(), code === undefined || code.trim() === "" ? "" : fenced(code)]
    .filter((part) => part !== "")
    .join("\n");
  if (text === "") throw new SlackError("text is required");
  if (text.length > MAX_TEXT)
    throw new SlackError(
      `The message is ${text.length} characters; the limit is ${MAX_TEXT}. Shorten it.`,
    );
  const thread = str(args, "thread_ts")?.trim() || undefined;
  if (thread !== undefined && !THREAD.test(thread))
    throw new SlackError("thread_ts is a Slack timestamp such as 1700000000.000100");
  const channel = await api.resolve(str(args, "channel") ?? "", config.channelTypes);
  // The token and form separators come on top of the text; the host takes 16 KiB.
  if (
    encodedLength({ channel: channel.id, text, ...(thread ? { thread_ts: thread } : {}) }) >
    MAX_FORM
  )
    throw new SlackError("The message is too long to send once encoded; shorten it.");
  const where = label(channel);
  return {
    action: thread ? `Reply in ${where}` : `Post to ${where}`,
    channel,
    thread,
    text,
    target: `${where}${channel.id !== channel.name && channel.name !== "" ? ` (${channel.id})` : ""} · ${thread ? `reply in the thread of ${thread}` : "new message"} · POST ${config.endpoint}/chat.postMessage`,
  };
}
