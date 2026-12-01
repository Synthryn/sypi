import { createHash } from "node:crypto";
import { DiscordError, MAX_TEXT, SNOWFLAKE, type Discord } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Channel } from "./models.ts";
import { place, str, type Args } from "./tools.ts";

/** A message the user must approve before anything is sent: exactly what and exactly where. */
export interface Staged {
  readonly action: string;
  readonly channel: Channel;
  /** The message this one replies to. */
  readonly replyTo: string | undefined;
  /** The text as Discord will receive it. */
  readonly text: string;
  readonly target: string;
}
const FENCE = "```";

/** A code block as Discord draws it; a zero-width space after every backtick keeps any run of them from forming a fence, so the code cannot end the block. */
export const fenced = (code: string): string =>
  `${FENCE}\n${code.replaceAll("`", "`\u200b").replace(/\n+$/u, "")}\n${FENCE}`;

export async function describePost(
  args: Args,
  api: Discord,
  config: Configuration,
): Promise<Staged> {
  const body = str(args, "text") ?? "";
  const code = str(args, "code");
  const text = [body.trim(), code === undefined || code.trim() === "" ? "" : fenced(code)]
    .filter((part) => part !== "")
    .join("\n");
  if (text === "") throw new DiscordError("text is required");
  if (text.length > MAX_TEXT)
    throw new DiscordError(
      `The message is ${text.length} characters; Discord's limit is ${MAX_TEXT}. Shorten it.`,
    );
  const replyTo = str(args, "reply_to")?.trim() || undefined;
  if (replyTo !== undefined && !SNOWFLAKE.test(replyTo))
    throw new DiscordError("reply_to is a message id (a long number)");
  const channel = await api.resolve(str(args, "channel") ?? "");
  const where = place(channel);
  return {
    action: replyTo ? `Reply in ${where}` : `Post to ${where}`,
    channel,
    replyTo,
    text,
    target: `${where} (${channel.id}) · ${replyTo ? `reply to message ${replyTo}` : "new message"} · no mention in it notifies anyone · POST ${config.endpoint}/channels/${channel.id}/messages`,
  };
}

/** What a refused login is remembered by: never the token itself. */
export const refusal = (gateway: string, token: string | undefined): string =>
  createHash("sha256")
    .update(`${gateway}\n${token ?? ""}`)
    .digest("hex");
