import { type PluginHostNotification } from "./plugin-host-contract.ts";
import {
  type Guard,
  text,
  shape,
  integer,
  oneOf,
  isPluginHostId,
  isPluginHostGrants,
  label,
  sequence,
} from "./plugin-host-guards.ts";

export const CHANNEL_DATA_BYTES = 32768;
export const CHANNEL_TEXT_BYTES = 8192;
/** The most UTF-8 bytes an approval summary may carry in a `plugin.channel.approval` frame. */
export const CHANNEL_APPROVAL_SUMMARY_BYTES = 2048;
const jobStatus = oneOf("running", "exited", "failed", "cancelled", "timed_out");
export const notifications: Record<PluginHostNotification["method"], Guard> = {
  "plugin.job.update": (value) =>
    shape(
      value,
      { instanceId: isPluginHostId, jobId: isPluginHostId },
      {
        status: jobStatus,
        exitCode: (item) => item === null || integer(-1_000_000, 1_000_000)(item),
        append: (item) => text(item, 8192),
      },
    ),
  "plugin.job.stop": (value) => shape(value, { instanceId: isPluginHostId, jobId: isPluginHostId }),
  "plugin.job.input": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      jobId: isPluginHostId,
      text: (item) => text(item, 4096),
    }),
  "plugin.channel.connect": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      url: (u) => text(u, 2048, 1),
    }),
  "plugin.channel.send": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      data: (d) => text(d, CHANNEL_DATA_BYTES, 1),
    }),
  "plugin.channel.close": (value) =>
    shape(value, { instanceId: isPluginHostId, channelId: isPluginHostId }),
  "plugin.channel.inbound": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      sender: isPluginHostId,
      conversation: isPluginHostId,
      text: (t) => text(t, CHANNEL_TEXT_BYTES, 1),
    }),
  "plugin.channel.answer": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      sender: isPluginHostId,
      conversation: isPluginHostId,
      approvalId: isPluginHostId,
      nonce: (n) => text(n, 128, 1),
      decision: oneOf("approve", "deny"),
    }),
  "plugin.channel.event": (value) =>
    shape(
      value,
      {
        instanceId: isPluginHostId,
        channelId: isPluginHostId,
        kind: oneOf("open", "message", "closed"),
      },
      { data: (d) => text(d, CHANNEL_DATA_BYTES), code: integer(0, 65535) },
    ),
  "plugin.channel.reply": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      conversation: isPluginHostId,
      text: (t) => text(t, CHANNEL_TEXT_BYTES, 1),
      occurrenceId: isPluginHostId,
      remainingMs: integer(1, 600000),
    }),
  "plugin.channel.wake": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      occurrenceId: isPluginHostId,
      remainingMs: integer(1, 600000),
    }),
  "plugin.channel.approval": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      conversation: isPluginHostId,
      approvalId: isPluginHostId,
      nonce: (n) => text(n, 128, 1),
      summary: (t) => text(t, CHANNEL_APPROVAL_SUMMARY_BYTES, 1),
      expiresAt: integer(0, Number.MAX_SAFE_INTEGER),
      occurrenceId: isPluginHostId,
      remainingMs: integer(1, 600000),
    }),
  "host.events.closed": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      subscriptionId: isPluginHostId,
      streamId: isPluginHostId,
      lastSequence: sequence,
      reason: oneOf("overflow", "revoked", "disabled", "deadline", "disposed"),
    }),
  "plugin.diagnostic": (value) =>
    shape(
      value,
      {
        instanceId: isPluginHostId,
        severity: oneOf("debug", "info", "warning", "error"),
        code: isPluginHostId,
        message: label,
      },
      { invocationId: isPluginHostId },
    ),
  "host.authority.changed": (value) =>
    shape(value, { instanceId: isPluginHostId, grants: isPluginHostGrants }),
};
