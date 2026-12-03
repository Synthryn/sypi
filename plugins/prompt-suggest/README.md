# Prompt Suggest (optional)

`@sypi/prompt-suggest` is separately installed; core neither imports nor bundles it. After a reply it asks your fast
model to guess what you will type next and shows the guess as dimmed ghost text in the empty message box. **Tab**
accepts it into the box (you can edit it before sending); typing anything dismisses it. **Off by default.**

## Settings (Settings > Plugins)

| Setting                         | Default | Meaning                                                       |
| ------------------------------- | ------- | ------------------------------------------------------------- |
| Suggest my next message         | off     | While off nothing is sent anywhere and no suggestion is shown |
| Longest suggestion (characters) | 120     | 20 to 400                                                     |

Core settings that apply: `composer.ghostText` (hides every package's suggestion when off),
`runtime.backgroundModelTokens` and `runtime.backgroundModelSeconds` (output and time budget of the model call).

## What is sent

Only while enabled, after a completed run: the text of the session's last message from you and last reply (each cut to
2000 characters, already redacted by the host), asked of the `fast` model role through the `model.background` effect.
A failed or cancelled run sends nothing, and the call is refused in offline mode or when the token budget is 0.
