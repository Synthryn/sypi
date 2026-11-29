/**
 * Answers shaped as Slack's Web API documents them: every reply is `{ ok, ... }`, ids are upper-case
 * (C public channel, G private, U user), a message's `ts` is "seconds.microseconds" and doubles as its id,
 * a thread's first message carries `reply_count`, and a channel list pages by `response_metadata.next_cursor`.
 */
export const GENERAL = {
  id: "C01GENERAL",
  name: "general",
  is_private: false,
  is_im: false,
  is_mpim: false,
  num_members: 42,
};
export const SECRET = {
  id: "G03SECRET0",
  name: "leads",
  is_private: true,
  is_im: false,
  is_mpim: false,
  num_members: 4,
};
export const RANDOM = {
  id: "C02RANDOM0",
  name: "random",
  is_private: false,
  is_im: false,
  is_mpim: false,
  num_members: 40,
};
/** A channel the token is not in. */
export const OTHER = {
  id: "C04OTHER00",
  name: "elsewhere",
  is_private: false,
  is_im: false,
  is_mpim: false,
  num_members: 9,
};
export const MEMBER_CHANNELS = [GENERAL, SECRET, RANDOM];

export const USERS: Record<string, { name: string; display: string; real: string }> = {
  U01ANA0000: { name: "ana", display: "ana", real: "Ana L" },
  U01JAROD00: { name: "jarod", display: "", real: "Jarod K" },
};
export const userInfo = (id: string) => {
  const found = USERS[id];
  return found
    ? {
        ok: true,
        user: {
          id,
          name: found.name,
          profile: { display_name: found.display, real_name: found.real },
        },
      }
    : { ok: false, error: "user_not_found" };
};

export const PARENT = {
  type: "message",
  user: "U01ANA0000",
  text: "Deploy is out <@U01JAROD00> :tada: <https://example.org/notes|release notes> &amp; <https://example.org/x> in <#C02RANDOM0|random> <!here>",
  ts: "1763632200.000100",
  thread_ts: "1763632200.000100",
  reply_count: 2,
};
export const SECOND = {
  type: "message",
  user: "U01JAROD00",
  text: "Thanks &lt;3",
  ts: "1763632500.000200",
};
export const THIRD = {
  type: "message",
  bot_id: "B01BOT0000",
  username: "ci-bot",
  text: "",
  ts: "1763632800.000300",
};
/** conversations.history answers newest first. */
export const HISTORY = [THIRD, SECOND, PARENT];
export const REPLY_ONE = {
  type: "message",
  user: "U01JAROD00",
  text: "On it",
  ts: "1763632300.000110",
  thread_ts: "1763632200.000100",
};
export const REPLY_TWO = {
  type: "message",
  user: "U01ANA0000",
  text: "Shipped",
  ts: "1763632400.000120",
  thread_ts: "1763632200.000100",
};
export const THREAD = [PARENT, REPLY_ONE, REPLY_TWO];

export const MATCHES = [
  {
    type: "message",
    user: "U01ANA0000",
    username: "ana",
    text: "deploy finished",
    ts: "1763632200.000100",
    permalink: "https://acme.slack.com/archives/C01GENERAL/p1763632200000100",
    channel: { id: "C01GENERAL", name: "general" },
  },
  {
    type: "message",
    username: "ci-bot",
    text: "deploy started",
    ts: "1763600000.000900",
    permalink: "https://acme.slack.com/archives/G03SECRET0/p1763600000000900",
    channel: { id: "G03SECRET0", name: "leads" },
  },
];

export const POSTED = {
  ok: true,
  channel: "C01GENERAL",
  ts: "1763640000.000200",
  message: { type: "message", text: "hi", ts: "1763640000.000200" },
};
