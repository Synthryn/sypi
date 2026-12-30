// Every message is fixed text plus a plugin's display name, so none can carry a path or a secret.
const MESSAGES = {
  busy: () => "Another plugin change is in progress; try again when it finishes.",
  activating: () => "Plugins are starting or restarting; try again in a moment.",
  "not-installed": (name: string) => `${name} is not installed; refresh the list.`,
  "review-gone": () => "This review is no longer open; review the plugin again.",
  "plugins-changed": () => "Plugins changed since you reviewed; review again.",
  "settings-changed": () => "Plugin settings changed since you reviewed; review again.",
  "profile-changed": () => "Your profile changed since you reviewed; review again.",
  withdrawn: (name: string) => `${name} was removed; review it again before turning it on.`,
  "no-drain": (name: string) =>
    `${name} has no update waiting to finish here; check it in Extensions.`,
  "other-window": (name: string) =>
    `${name}'s update was started in another window; finish it there.`,
  "other-profile": (name: string) =>
    `${name}'s update was started under another profile; switch to it to finish.`,
  "runtime-missing": (name: string, missing: string) =>
    `${name} needs a runtime SyPi can't install here: ${missing}.`,
  undeclared: (name: string, missing: string) =>
    `${name} declares ${missing}, which its reviewed manifest does not cover (hooks, ui.surfaces, ui.richRenderers or the matching entry); add it and review again.`,
  closing: () =>
    "SyPi is closing, so this plugin change didn't start. Try again after SyPi restarts.",
  "enablement-raced": () => "Plugin settings changed while saving; try again.",
  migrated: () =>
    "A plugin's data may have been migrated and was not rolled back; the previous version may not read it.",
} satisfies Record<string, (name: string, missing: string) => string>;

type PluginRefusalKind = keyof typeof MESSAGES;

/** A plugin change refused for a reason the person can act on; the runtime sends its message as is. */
export class PluginRefusal extends Error {
  readonly kind: PluginRefusalKind;
  constructor(kind: PluginRefusalKind, name = "", missing = "") {
    super(MESSAGES[kind](name, missing));
    this.kind = kind;
  }
}
