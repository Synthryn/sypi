/**
 * Settings an agent may never propose a change to, even with the person's approval card: credentials
 * and secrets, and what weakens a protection (approval modes, model writes, unattended runs, the
 * programs a pane starts, grants, redaction). The runtime refuses before asking; the client checks
 * again against its own settings.
 */
const PROTECTED: readonly (readonly [RegExp, string])[] = [
  [/secret|token|password|passphrase|credential|api.?key|private.?key/iu, "a credential or secret"],
  [
    /^(approvals|grants|redaction)\.|modelwrites|unattended|permission/iu,
    "an approval, grant or protection setting",
  ],
  [/program/iu, "a setting that names a program to run"],
  [
    /^runtime\.(allow|commandapproval)|sandbox|browserconfig|directorywrites|(^|\.)(command|args|cwd|shell)$|path$/iu,
    "a setting that widens what the agent may run or write",
  ],
  [/confirm[a-z]|ntfy|signin|url$/iu, "a consent prompt, a network destination or a sign-in store"],
];

/** Why `key` may not be changed by an agent, or undefined when the person may be asked about it. */
export function protectedSettingReason(key: string): string | undefined {
  return PROTECTED.find(([pattern]) => pattern.test(key))?.[1];
}
