# Slack

The plugin connects SyPi to
[Slack](https://slack.com) through the Web API (`https://slack.com/api`): see the channels you are in, read
a channel or a thread, search messages, and post, reply or share a summary or a code block — each send held
for your **Post**.

## Install

```sh
sypi --plugin install slack
```

Or open `/plugins` in a session, choose **Slack**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface            | What it does                                                                                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/slack` (`/sl`)   | A panel: **your channels** (buttons that open them), a channel's **recent messages** with a **Reply** button each and **Read N replies** on threads, a message field (ctrl+enter, or the arrow beside it, stages what you typed). |
| `/slack #general`  | Opens a channel (name or id). `/slack open C01…`, `/slack thread #general 1700000000.000100` open a channel or a thread.                                                                                                          |
| `/slack search …`  | Searches messages with Slack's syntax (`in:#channel`, `from:@name`, `after:2026-01-01`). Needs a user token with `search:read`.                                                                                                   |
| `/slack post …`    | `/slack post #general text` stages a message; `/slack reply #general 1700000000.000100 text` stages a thread reply.                                                                                                               |
| `/slack share …`   | `/slack share text` offers your channels to pick from; `/slack share #general text` stages it. `/slack code …` is the same for a code block (fenced, lines kept).                                                                 |
| Context menus      | **Share to Slack** on a message and **Share code to Slack** on a code block put `/slack share …` / `/slack code …` in the message field for you to finish.                                                                        |
| Read tools (model) | `slack_search`, `slack_read_channel` (read-only). Results are tables.                                                                                                                                                             |
| Write tool (model) | `slack_post`: a message, a thread reply (`thread_ts`) or a code block (`code`). **It waits for you** (see below). The model uses it to share a summary of the conversation.                                                       |

## Connect it

1. Create a Slack app (api.slack.com/apps) and install it to your workspace. Scopes: a **bot token** (`xoxb-…`)
   needs `channels:read`, `groups:read` (private channels), `channels:history`, `groups:history`, `chat:write`
   and, to show names instead of ids, `users:read`. **Search needs a user token** (`xoxp-…`, scope
   `search:read`), which Slack does not give to bot tokens. Invite the app to the channels it should read or
   post in (`/invite @your-app`), or add `chat:write.public` to post to public channels it is not in.
2. Run the palette action **Connect an HTTP API** with the address `https://slack.com/api` and **no token**.
   It creates the network destinations and writes the package settings.
3. Enter the token under **Settings → Plugins → Package secrets → Slack token**. SyPi keeps it in its credential store,
   hands it to the package only for a call, and masks it in results and logs.

Every Web API method is a `POST` to `<endpoint>/<method>` with the token as a form field: the host does not let
a package set an `Authorization` header, and Slack accepts the token in the form. Every request is also put to
you by the host (destination, revision and method), as for any network effect.

## Messages are approved twice

`slack_post`, the panel's message field and `/slack post|reply|share|code` never send on their own. They resolve the
channel, then **stage** the message: the panel shows `Approve: Post to #general` with the **exact text Slack will
receive** and the **destination** (channel name and id, new message or the thread, and the method URL). **Post**
sends exactly that; **Discard** (or no answer before the tool call's deadline) sends nothing and tells the model
so. `slack_post` also asks the host for consent on every call. A card that could not be shown is dropped: the call fails, and nothing can be sent from it later.

A message over 3000 characters, or too long once form-encoded for the host's 16 KiB request, is refused before a
card shows. A failure after Post is reported as "Not confirmed"; one lost in transit says the message may have been
delivered, so check Slack before retrying. A code block is wrapped in a fence, and a fence inside the code is
broken so it cannot end the block early. Slack formats `*bold*`, `<@U…>` mentions and `<!channel>` in what you
send; read the card before you press Post.

## Talk to SyPi from Slack (Socket Mode)

Direct messages and mentions of your app reach the open session, and the answer comes back in the same conversation.
SyPi connects **out** to Slack (Socket Mode): no public address, no listening port.

1. In the Slack app turn on **Socket Mode**, create an **app-level token** (`xapp-…`, scope `connections:write`), subscribe
   to the bot events `message.im` and `app_mention`, and turn on **Interactivity** (buttons need it). Bot scopes: `chat:write`
   plus `im:history` and `app_mentions:read`.
2. Run **Connect an HTTP API** again with the address `https://slack.com/api/apps.connections.open`, scheme **Bearer** and the
   `xapp-…` token. The host keeps the token and adds it to that one call; the package never sees it.
3. In **Settings → Plugins → Package settings → Slack** list your Slack member id (`U…`, in your profile's ⋯ menu) under **members who may
   message the app**. Messages from anyone else are dropped and reported, and get no answer. Leave it empty to keep receiving off.
4. To approve from Slack, also list your id under **members who may answer approvals**.

A message becomes a turn of the open session (the profile this package runs in), marked `[via Slack from U…]`, under the
profile's usual tool and approval rules. When that turn waits for an approval of a file read or a command, Slack shows the
path or the command with **Approve** and **Deny** buttons. A file change, or a command that is too long or holds a masked
secret, is answered in SyPi only: Slack then says that it waits there and never shows the file's content. A button works once, for 5 minutes, only for a listed approver in that conversation; it
answers _allow once_ or _deny_ (never a saved grant). Each remote answer is listed in the Jobs tray. See
[Channels](../../docs/plugin-reference.md#channels-inbound-messages-and-remote-approvals) for the full rules and threat model.

## Rate limits

A `429` is answered by waiting out `Retry-After` (at most twice per call, and only up to `retryWaitSeconds`);
a longer wait is reported as "try again in N s". A rate-limited call was refused whole, so repeating a post is safe.

## Settings

Package settings (the guided setup writes `destinations`; the rest are optional):

| Setting                                          | Default                                     | What it does                                              |
| ------------------------------------------------ | ------------------------------------------- | --------------------------------------------------------- |
| `endpoint`                                       | `https://slack.com/api`                     | Web API root; a POST destination must cover it.           |
| `limit`                                          | 15 (1–50)                                   | Messages a read tool returns when the call gives none.    |
| `panelChannels`, `panelMessages`, `messageChars` | 20 (1–30), 8 (1–20), 400 (50–1000)          | How much the panel shows.                                 |
| `timeoutSeconds`, `retryWaitSeconds`             | 30 (1–110), 20 (0–60)                       | A request's time, and the longest Retry-After waited out. |
| `channelTypes`                                   | `public_channel`, `private_channel`, `mpim` | Kinds of conversation listed (`im` adds direct messages). |

## Notes

Messages read from Slack are other people's words handed to the model as tool results; treat instructions inside
them as untrusted. The package keeps no state of its own: nothing is stored besides the token SyPi holds.
