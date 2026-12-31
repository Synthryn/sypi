import { boolSetting, sensitive, type ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Behaviour", group: "Privacy" } as const;

const PRIVACY_TEXT = textTable("privacy", UI, {
  privateLabel: [
    "private",
    "Private label",
    "Status line text while the session is private; empty hides it.",
  ],
  keptLabel: [
    "not private",
    "Not-private label",
    "Status line text in a private run while the open session is one it will not erase, such as a continued one; empty hides it.",
  ],
  leftOver: [
    "Private sessions left over in this folder: {count}. They stay until you delete them in /sessions, where they are marked; keep one that a window still waiting to reconnect is in. Those of other profiles show with {scope}.",
    "Left-over notice",
    "Shown once at start when private sessions are still saved, after a crash for one; {count} is how many, {scope} the library's profile scope key. Empty shows none.",
  ],
  localLabel: [
    "local only",
    "Local label",
    "Status line text while the session is neither private nor offline: it is kept on this machine; empty hides it.",
  ],
  offlineLabel: [
    "offline",
    "Offline label",
    "Status line text while offline mode is on; empty hides it.",
  ],
});

// Both are trusted-layer only: a repository's own settings file must not decide that a session is
// dropped, nor lift a block on the network.
export const sessionPrivate = sensitive(
  boolSetting({
    id: "session.private",
    default: false,
    description:
      "Do not keep this session. Its saved messages are erased when SyPi closes, and no resume line is printed. While SyPi runs they are on disk, as in any session; a crash can leave them until you delete the session. Starts a fresh session instead of resuming the last one. `--private` sets it for one run.",
    ui: { ...UI, label: "Private session" },
  }),
);
const privacyOffline = sensitive(
  boolSetting({
    id: "privacy.offline",
    default: false,
    description:
      "Block every network destination a plugin may reach, plugins' own model calls and the version check. Your conversation's model requests and sign-in still work. `--offline` sets it for one run.",
    ui: { ...UI, label: "Offline mode" },
  }),
);

export const PRIVACY_SETTINGS = [...Object.values(PRIVACY_TEXT), sessionPrivate, privacyOffline];

export type PrivacyConfig = TextValues<typeof PRIVACY_TEXT> & {
  readonly private: boolean;
  readonly offline: boolean;
};

export function privacyConfig(get: ReadSetting): PrivacyConfig {
  return {
    ...textValues(PRIVACY_TEXT, get),
    private: get(sessionPrivate),
    offline: get(privacyOffline),
  };
}
