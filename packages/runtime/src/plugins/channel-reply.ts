import { CHANNEL_TEXT_BYTES } from "../../../protocol/src/plugin-host-notifications.ts";
import { OCCURRENCE_MS, type ChannelInstance, type ChannelPorts } from "./channel-types.ts";

/** `value` cut to at most `bytes` UTF-8 bytes on a code-point boundary (a frame carries bytes, not characters). */
function cutBytes(value: string, bytes: number): string {
  let used = 0;
  let out = "";
  for (const unit of value) {
    // A lone surrogate is not text; it becomes U+FFFD, as a well-formed string would carry it.
    const point = /[\ud800-\udfff]/u.test(unit) ? "\ufffd" : unit;
    used += Buffer.byteLength(point);
    if (used > bytes) break;
    out += point;
  }
  return out;
}

/** Sends a reply into one of the channel's conversations: redacted, and cut to the frame limit. */
export function replyTo(
  ports: ChannelPorts,
  instance: ChannelInstance,
  channel: string,
  conversation: string,
  text: string,
) {
  const occurrenceId = ports.occurrence(instance.instanceId, OCCURRENCE_MS);
  if (occurrenceId === undefined) return;
  ports.notify(instance.instanceId, {
    method: "plugin.channel.reply",
    params: {
      channelId: channel,
      conversation,
      text: cutBytes(ports.redact(text), CHANNEL_TEXT_BYTES),
      occurrenceId,
      remainingMs: OCCURRENCE_MS,
    },
  });
}
