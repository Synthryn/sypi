/**
 * Settings an agent may never propose a change to, even with the person's approval card: credentials
 * and secrets, and what weakens a protection (approval modes, model writes, unattended runs, the
 * programs a pane starts, grants, redaction). The runtime refuses before asking; the client checks
 * again against its own settings. A setting the registry marks `sensitive` is refused as well
 * (`settingRefusal`), so protection never rests on a name alone.
 */
const PROTECTED: readonly (readonly [RegExp, string])[] = [
  [/secret|token|password|passphrase|credential|api.?key|private.?key/iu, "a credential or secret"],
  [
    /^(approvals|grants|redaction)\.|(model|settings)writes|unattended|permission/iu,
    "an approval, grant or protection setting",
  ],
  [/program/iu, "a setting that names a program to run"],
  [
    /^runtime\.(allow|commandapproval)|sandbox|browserconfig|directorywrites|(^|\.)(command|args|cwd|shell)$|(path|director(y|ies)|folder|roots?)$/iu,
    "a setting that widens what the agent may run or write, or names a path",
  ],
  [/confirm[a-z]|ntfy|signin|url$/iu, "a consent prompt, a network destination or a sign-in store"],
];

/** Why `key` may not be changed by an agent, or undefined when the person may be asked about it. */
export function protectedSettingReason(key: string): string | undefined {
  return PROTECTED.find(([pattern]) => pattern.test(key))?.[1];
}

/** Why `key` is refused to an agent: a protected name, or the registry's `sensitive` mark. */
export function settingRefusal(key: string, sensitive: boolean): string | undefined {
  return (
    protectedSettingReason(key) ??
    (sensitive
      ? "a sensitive setting (it runs a program, reaches a URL or weakens a protection)"
      : undefined)
  );
}

/** Longest description or value text the client sends per setting; the runtime drops an entry beyond it. */
export const MAX_CATALOG_TEXT = 8192;

/** Most settings one catalog lists; the client stops there and the runtime ignores any beyond. */
export const MAX_CATALOG_ENTRIES = 4096;

export const SETTING_SOURCES = ["default", "global", "project", "profile", "live"] as const;
export type SettingSource = (typeof SETTING_SOURCES)[number];

export const SETTING_TYPES = ["boolean", "integer", "string", "enum", "object"] as const;

/**
 * One user setting as the client describes it to the runtime, so the agent can discover it. A
 * refused setting carries no `value`; the runtime derives the refusal itself from `id` and `sensitive`.
 */
export type SettingCatalogEntry = {
  readonly id: string;
  readonly type: (typeof SETTING_TYPES)[number];
  readonly description: string;
  readonly sensitive: boolean;
  /** The current effective value as text (JSON for a structured one). */
  readonly value?: string;
  /** The value was too long to send, so `value` is absent though the setting is not refused. */
  readonly valueOmitted?: boolean;
  /** The built-in default as text; absent for a refused setting and for one whose default is too long. */
  readonly default?: string;
  /** The layer the current value comes from, as `Provenance.layer` names it; absent for a refused setting. */
  readonly source?: SettingSource;
  readonly options?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  /** A change waits for a restart before it applies. */
  readonly restart?: boolean;
  /** The layers a change may go to: this run of SyPi (`live`) and the user's settings file (`global`). */
  readonly live: boolean;
  readonly global: boolean;
};

/**
 * A catalog entry as it travels: a field that equals its usual value (`sensitive: false`, `live` and
 * `global` true) is left out, and the runtime fills it back in. `value` is sent in a full catalog only.
 */
export type SettingCatalogWire = Omit<SettingCatalogEntry, "sensitive" | "live" | "global"> & {
  readonly sensitive?: true;
  readonly live?: false;
  readonly global?: false;
};

/** The static settings catalog, sent when the runtime does not hold it yet. `revision` names its static part. */
export type SettingCatalogPush = {
  readonly revision: string;
  readonly entries: readonly SettingCatalogWire[];
};

/**
 * The values that changed since the catalog the runtime holds, by setting id; `null` marks a value
 * that is too long to send. `sources` names the layer of each changed value that has one. Applies
 * only to the catalog with this `revision`.
 */
export type SettingValuesPush = {
  readonly revision: string;
  readonly values: Readonly<Record<string, string | null>>;
  readonly sources?: Readonly<Record<string, SettingSource>>;
};
