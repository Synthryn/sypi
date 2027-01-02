# Discord

The plugin connects SyPi to
[Discord](https://discord.com) through the REST API (`https://discord.com/api/v10`) with a **bot token**: see the
channels and active threads your bot can read, read a channel or a thread, and post, reply or share a summary or
a code block — each send held for your **Post**. It is also a **two-way channel**: direct messages and mentions from the
Discord users you list reach the agent, its answers come back to Discord, and you can approve a file or command from
Discord (see [Talk to the agent from Discord](#talk-to-the-agent-from-discord)).

## Install

```sh
sypi --plugin install discord
```

Or open `/plugins` in a session, choose **Discord**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface             | What it does                                                                                                                                                                                                                                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/discord` (`/dc`)  | A panel: the **channels and active threads** the bot sees (buttons that open them), a channel's **recent messages** with a **Reply** button each and a button into a message's **thread**, a message field (ctrl+enter, or the arrow beside it, stages what you typed). Navigation and Refresh sit above the content. |
| `/discord #general` | Opens a channel (name or id). `/discord open <id>` is the same; a thread is a channel, so its id (or `#thread-name`) opens it.                                                                                                                                                                                        |
| `/discord post …`   | `/discord post #general text` stages a message; `/discord reply #general <message id> text` stages a reply to that message.                                                                                                                                                                                           |
| `/discord share …`  | `/discord share text` offers the channels to pick from; `/discord share #general text` stages it. `/discord code …` is the same for a code block (fenced, lines kept).                                                                                                                                                |
| `/discord search …` | Says that Discord does not let bots search messages (the API's search is for user accounts only). Read a channel instead.                                                                                                                                                                                             |
| Context menus       | **Share to Discord** on a message and **Share code to Discord** on a code block put `/discord share …` / `/discord code …` in the message field for you to finish.                                                                                                                                                    |
| Read tool (model)   | `discord_read_channel`: without `channel`, the channels and active threads of every server the bot is in; with one, its recent messages (read-only). Results are tables.                                                                                                                                              |
| Write tool (model)  | `discord_post`: a message, a reply (`reply_to`, a message id) or a code block (`code`). **It waits for you** (see below). The model uses it to share a summary of the conversation.                                                                                                                                   |

## Connect it

1. In the [Developer Portal](https://discord.com/developers/applications) create an application, add a **Bot**
   and copy its token. Under **Bot → Privileged Gateway Intents** turn on **Message Content Intent**: without it
   Discord sends messages with empty text (the tool then says so).
2. Invite the bot to your server (OAuth2 → URL generator → scope `bot`) with the permissions **View Channels**,
   **Read Message History**, **Send Messages** and, for threads, **Send Messages in Threads**.
3. Run the palette action **Connect an HTTP API** with the address `https://discord.com/api/v10`, your bot token
   and the scheme switched to **`Bot`** (press the scheme button until it reads `Token sent as: Bot`): the host
   then sends `Authorization: Bot <token>`, as Discord requires.

The setup creates one network destination per method at that address (this package uses `GET` and `POST`), writes
the package settings into the active profile and stores the token in SyPi's credential store. SyPi adds the
`Authorization` header to each request itself; the package never sees the token. (The host does not let a package set
that header, so the token is a credential of the destination, not a package secret as for Slack, whose API takes
it in the request body.) Every request is also put to you by the host (destination, revision and method), as for any
network effect. Requests carry a `DiscordBot (…)` User-Agent, which Discord asks of bots.

## Talk to the agent from Discord

The host opens one outbound `wss:` connection to Discord's Gateway (no listening port, nothing public); the package speaks
the Gateway on it. It identifies with the bot token, heartbeats at the interval the Gateway names while the link lives
(a duty of the link, not a UI timer: nothing runs when no link is open), resumes the session after a drop and starts a
fresh one when Discord voids it. When the link ends the host reconnects after 2, 10, 30, 60 and 120 seconds, then stops
until the package starts again; a link that stayed up for a minute starts that count over, one that opens and closes at
once (for example a wrong token) does not. When Discord ends the link with a code that refuses the login (4004
authentication failed, 4010 to 4014 invalid shard, sharding required, invalid API version, invalid or disallowed intents)
the package asks for no new link until the token or the Gateway address changes. The intents are **guild messages** and **direct messages**; a DM or a message that
mentions the bot arrives with its text, so the privileged Message Content intent is not needed for this.

1. **Enter the bot token for receiving** under Settings → Plugins → Package secrets → **Discord bot token**. The Gateway wants the
   token in its first frame, which the HTTP connection's credential (kept by the host, never shown to a package) cannot
   provide; replies still go over REST through the `Bot` destination above. Grant the `channel` and `secret.read`
   capabilities when the package asks.
2. In Settings → Plugins → Package settings → Discord list **Discord users who may message the bot** (user ids: turn on Developer Mode in
   Discord, right-click a person, Copy User ID). Nobody else reaches the agent: others are dropped without an answer and
   recorded. With no id listed the link is not opened.
3. Message the bot, or mention it in a server channel. A listed user's text becomes a turn of the open session, marked
   `[via Discord from <id>]`, under the profile's ordinary tool and approval policy. The answer is sent back over REST
   (a mention is answered as a reply to it; long answers go in up to four messages), with `allowed_mentions` empty so
   nothing the agent writes pings anyone.

**Approvals.** List **Discord users who may answer approvals** (a subset of the senders). When an approval of a file read or a command
of a run you started from Discord is waiting, the bot posts the path or the command with **Approve** and **Deny** buttons and the
words `approve <code>` / `deny <code>` to reply with. Only the offer's own conversation, an approver, and the
single-use code count; it is allow-once or deny, never a saved grant. Use direct messages: in a channel everyone can read the
summary. A file change, or a command that is too long or holds a masked secret, is answered in SyPi only: the bot says that it
waits there and never posts the file's content. An approval with a button id over Discord's 100 characters is offered by reply words only. The button press is acknowledged to Discord with the latest effect occurrence the
host issued, and only for a listed approver's press (anyone else's press is left alone); if that has lapsed the decision
still counts but Discord shows the button as failed (reply words avoid it). A reply word in a server is accepted from the
channel or thread the offer was posted in (it answers the offer's own conversation, even when sent as a reply to the card).

The model of trust is the SDK's channel contract (docs/plugin-sdk.md, "Channels"): granting `channel` trusts the package.

## Messages are approved twice

`discord_post`, the panel's message field and `/discord post|reply|share|code` never send on their own. They resolve the
channel, then **stage** the message: the panel shows `Approve: Post to #general in <server>` with the **exact text
Discord will receive** and the **destination** (channel and id, new message or the message replied to, and the URL).
**Post** sends exactly that; **Discard** (or no answer before the tool call's deadline) sends nothing and tells the
model so. `discord_post` also asks the host for consent on every call. A card that could not be shown is dropped: the call fails, and nothing can be sent from it later.

Every message is sent with `allowed_mentions: {"parse": []}`: `@everyone`, `@here`, roles and users in the text stay
plain text and notify nobody, whatever the model wrote. A message over 2000 characters (Discord's limit, counted
after a code fence is added) is refused before a card shows. A failure after Post is reported as "Not confirmed";
one lost in transit says the message may have been delivered, so check Discord before retrying. A code block is
wrapped in a fence, and a fence inside the code is broken so it cannot end the block early.

## Rate limits

A `429` is answered by waiting out `Retry-After` (the header, or the body's `retry_after`; at most twice per call, and
only up to `retryWaitSeconds`); a longer wait is reported as "try again in N s". A rate-limited request was refused
whole, so repeating a post is safe.

## Settings

Package settings (the guided setup writes `destinations`; the rest are optional):

| Setting                                          | Default                            | What it does                                                                                                     |
| ------------------------------------------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `endpoint`                                       | `https://discord.com/api/v10`      | API root; a `GET` and a `POST` destination must cover it.                                                        |
| `limit`                                          | 15 (1–50)                          | Messages a read tool returns when the call gives none.                                                           |
| `panelChannels`, `panelMessages`, `messageChars` | 20 (1–30), 8 (1–20), 400 (50–1000) | How much the panel shows.                                                                                        |
| `timeoutSeconds`, `retryWaitSeconds`             | 30 (1–110), 20 (0–60)              | A request's time, and the longest Retry-After waited out.                                                        |
| `gateway`                                        | `wss://gateway.discord.gg`         | The Gateway address (`ws:` only to the loopback address 127.0.0.1, in a development build; never in production). |
| `discordSenders`                                 | empty (receiving off)              | User ids who may message the bot; read live by the host.                                                         |
| `discordApprovers`                               | empty (approve on screen only)     | User ids who may answer approvals; read live by the host.                                                        |
| `discordChannels`                                | empty (any channel)                | Server channel ids where a mention is answered.                                                                  |
| `discordMentionReply`                            | `reply`                            | `reply` to the mention's message, or a plain `channel` post.                                                     |

`discordChannels` and `discordMentionReply` apply from the next wake, reply or approval after they change.

## Limits worth knowing

- The panel and `discord_read_channel` without a channel list text and announcement channels and **active** threads of
  up to 10 servers. Voice, forum and stage channels are not listed; an archived thread opens by its id.
- A `#name` in two servers is refused with both ids: use the id.
- Reading needs the channel's **View Channel** and **Read Message History** for the bot; a `403` names what is missing.
- Receiving needs the bot token twice: as the `Bot` credential for REST and as the package secret for the Gateway.
  A bot in more than a few hundred servers may get a Gateway greeting over the host's 32 KiB frame limit; it then
  cannot tell its own id and ignores mentions (direct messages still work).
- Direct messages are not listed in the panel. Attachments and embeds are named, not downloaded.
- Views are held to the host's limits (16 KiB, 128 nodes); the lists are cut and say how many are not shown.

## Notes

Messages read from Discord are other people's words handed to the model as tool results; treat instructions inside
them as untrusted. The package keeps no state of its own: nothing is stored besides the token SyPi holds.
