/**
 * Answers shaped as Discord's REST API documents them: ids are snowflakes (17-20 digits as strings), channel
 * `type` 0 is text, 2 voice, 4 category, 5 announcement, 11 a public thread; messages come newest first with
 * `author`, `content`, an ISO `timestamp`, `mentions`, and a `thread` on the message that started one.
 */
export const ACME = { id: "100000000000000001", name: "Acme" };
export const SIDE = { id: "100000000000000002", name: "Side project" };

const channel = (id: string, name: string, type: number, position: number, guild = ACME.id) => ({
  id,
  name,
  type,
  position,
  guild_id: guild,
  parent_id: null,
});
export const GENERAL = channel("200000000000000001", "general", 0, 0);
export const VOICE = channel("200000000000000002", "Lounge", 2, 1);
export const DEV = channel("200000000000000003", "dev", 0, 2);
export const NEWS = channel("200000000000000004", "news", 5, 3);
export const CATEGORY = channel("200000000000000005", "Text channels", 4, 4);
/** The same name in another server. */
export const SIDE_GENERAL = channel("200000000000000009", "general", 0, 0, SIDE.id);
export const GUILD_CHANNELS = [CATEGORY, DEV, VOICE, GENERAL, NEWS];
export const THREAD_CHANNEL = {
  id: "300000000000000001",
  name: "deploy-talk",
  type: 11,
  guild_id: ACME.id,
  parent_id: GENERAL.id,
  member_count: 3,
  message_count: 2,
};

const ana = { id: "400000000000000001", username: "ana", global_name: "Ana L", bot: false };
const jarod = { id: "400000000000000002", username: "jarod", global_name: null, bot: false };
const bot = { id: "400000000000000003", username: "ci-bot", global_name: null, bot: true };

export const PARENT = {
  id: "500000000000000001",
  channel_id: GENERAL.id,
  author: ana,
  content:
    "Deploy is out <@400000000000000002> :tada: <:ship:600000000000000001> in <#200000000000000003> <@&700000000000000001>",
  timestamp: "2025-11-20T10:30:00.123000+00:00",
  mentions: [jarod],
  attachments: [],
  embeds: [],
  thread: { id: THREAD_CHANNEL.id, name: THREAD_CHANNEL.name, message_count: 2 },
};
export const SECOND = {
  id: "500000000000000002",
  channel_id: GENERAL.id,
  author: jarod,
  content: "Thanks <@!400000000000000001>, at <t:1763634000:t>",
  timestamp: "2025-11-20T10:35:00.000000+00:00",
  mentions: [ana],
  attachments: [],
  embeds: [],
};
/** No text: the bot's post is an embed and a file. */
export const THIRD = {
  id: "500000000000000003",
  channel_id: GENERAL.id,
  author: bot,
  content: "",
  timestamp: "2025-11-20T10:40:00.000000+00:00",
  mentions: [],
  attachments: [{ id: "1", filename: "report.pdf" }],
  embeds: [{ title: "Build" }],
};
/** channels/<id>/messages answers newest first. */
export const HISTORY = [THIRD, SECOND, PARENT];

/** A thread's messages, newest first like any channel's. */
export const IN_THREAD = [
  {
    id: "500000000000000012",
    channel_id: THREAD_CHANNEL.id,
    author: ana,
    content: "Shipped",
    timestamp: "2025-11-20T10:32:00.000000+00:00",
    mentions: [],
    attachments: [],
    embeds: [],
  },
  {
    id: "500000000000000011",
    channel_id: THREAD_CHANNEL.id,
    author: jarod,
    content: "On it",
    timestamp: "2025-11-20T10:31:00.000000+00:00",
    mentions: [],
    attachments: [],
    embeds: [],
  },
];

export const POSTED = {
  id: "500000000000000099",
  channel_id: GENERAL.id,
  content: "hi",
  timestamp: "2025-11-20T11:00:00.000000+00:00",
};
