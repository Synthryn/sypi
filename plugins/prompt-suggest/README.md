# Prompt Suggest (optional, partial)

`@sypi/prompt-suggest` is separately installed; core neither imports nor bundles it. After a reply it asks your fast
model to guess what you will type next and shows the guess in the session panel with a **Use it** button that puts it
in the message box. **Off by default.**

## Settings (Settings > Plugins)

| Setting                         | Default | Meaning                                                  |
| ------------------------------- | ------- | -------------------------------------------------------- |
| Suggest my next message         | off     | While off nothing is sent anywhere and no panel is drawn |
| Longest suggestion (characters) | 120     | 20 to 400                                                |

## What is sent

Only while enabled, after a completed run: the text of the session's last message from you and last reply (each cut to
2000 characters, already redacted by the host), asked with the `fast` model role. A failed or cancelled run sends
nothing.

## Not available yet

- The guess is not ghost text in the message box and Tab does not accept it: the composer has no inline-suggestion
  surface for packages, so the panel button is the way in.
- The host does not yet let a package ask a model from an observer: `model.submit` is allowed only inside a command you
  typed, so the host refuses the call and the plugin reports `model.submit refused` as a diagnostic. The suggestion
  appears once the host offers a background fast-model call to observers.
