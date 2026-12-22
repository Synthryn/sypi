# Prompt Suggest

After a reply it asks your fast
model to guess what you will type next and shows the guess as dimmed ghost text in the empty message box. **Tab**
accepts it into the box (you can edit it before sending); typing anything dismisses it. **Off by default.**

## Install

```sh
sypi --plugin install prompt-suggest
```

Or open `/plugins` in a session, choose **Prompt Suggest**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Settings (Settings > Plugins)

| Setting                         | Default | Meaning                                                        |
| ------------------------------- | ------- | -------------------------------------------------------------- |
| Suggest my next message         | off     | While off nothing is sent anywhere and no suggestion is shown  |
| Longest suggestion (characters) | 120     | 20 to 400                                                      |
| Complete words from my prompts  | off     | Finishes the word you are typing from your own earlier prompts |
| Shortest word start to complete | 3       | 2 to 8 letters typed before a word is completed                |
| Most words remembered           | 2000    | 200 to 5000; the rarest, oldest words are forgotten first      |

Core settings that apply: `composer.ghostText` (hides every package's suggestion when off),
`runtime.backgroundModelTokens` and `runtime.backgroundModelSeconds` (output and time budget of the model call).

## What is sent

Only while enabled, after a completed run: the text of the session's last message from you and last reply (each cut to
2000 characters, already redacted by the host), asked of the `fast` model role through the `model.background` effect.
A failed or cancelled run sends nothing, and the call is refused in offline mode or when the token budget is 0.

## Word completion

Separate from the message guess and off by default (`wordCompletion`). Each message you send is split into
words (4 to 40 characters); the words are ranked by how often and how lately you used them and kept in the
package's saved state in your profile, on this device. While you type a word at the end of the box, the best
ranked word that starts with what you typed shows as `Tab: <word>` under the box, and **Tab** completes it
(an open completion menu gets Tab first; any other key just keeps typing). No model is asked and nothing is sent
anywhere.

A message that contains a secret (the same patterns SyPi hides from transcripts, or text the host already
redacted) teaches nothing. Past `wordHistory` words the rarest, oldest ones are forgotten. The vocabulary is
offered to the box when a message is sent or a run starts or settles, so a brand new session completes
words after its first message. `composer.ghostText` off hides completions too; turning `wordCompletion` off withdraws them.
