import type {
  PluginSecretOutcome,
  PluginSecretRow,
  PluginSecretsSource,
  PluginSecretTarget,
} from "../../../../../apps/sypi/src/runtime/plugin-secrets.ts";

const keyOf = (t: PluginSecretTarget) => JSON.stringify([t.origin, t.packageId, t.secretId]);

/** Secrets held in this process; values are kept only to refuse blanks. */
export function inMemoryPluginSecrets(declared: readonly PluginSecretRow[]): PluginSecretsSource {
  const stored = new Map<string, Set<string>>(
    declared.map((row) => [
      JSON.stringify([row.origin, row.packageId, row.secretId]),
      new Set(row.names),
    ]),
  );
  const names = (t: PluginSecretTarget): PluginSecretOutcome => ({
    ok: true,
    names: [...(stored.get(keyOf(t)) ?? [])].toSorted((a, b) => a.localeCompare(b)),
  });
  return {
    list: () =>
      Promise.resolve({
        ok: true,
        rows: declared.map((row) => ({
          ...row,
          names: (names(row) as { names: readonly string[] }).names,
        })),
      }),
    set(target, name, value) {
      if (value.length < 4) return Promise.resolve({ ok: false, reason: "invalid plugin secret" });
      stored.get(keyOf(target))?.add(name);
      return Promise.resolve(names(target));
    },
    clear(target, name) {
      stored.get(keyOf(target))?.delete(name);
      return Promise.resolve(names(target));
    },
  };
}
