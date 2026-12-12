import type { PluginSecretsConfig } from "../../config/domains/plugin-secrets.ts";
import type {
  PluginSecretOutcome,
  PluginSecretRow,
  PluginSecretsSource,
} from "../../runtime/plugin-secrets.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { editMasked } from "../mcp/model.ts";

export const rowKey = (row: Pick<PluginSecretRow, "origin" | "packageId" | "secretId">): string =>
  JSON.stringify([row.origin, row.packageId, row.secretId]);

export interface SecretsState {
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly rows: readonly PluginSecretRow[];
  /** What was typed per secret; kept here so it survives a redraw and is dropped once sent. */
  readonly values: Readonly<Record<string, string>>;
  /** The name typed for a keyed secret (a connection, an environment). */
  readonly names: Readonly<Record<string, string>>;
  readonly notice: string | undefined;
  readonly error: string | undefined;
}

export interface PluginSecrets {
  readonly state: Store<SecretsState>;
  /** Reads the list again; `notice` is shown once the read succeeds, so a pressed Refresh visibly answers. */
  readonly refresh: (notice?: string) => Promise<void>;
  /** The secret field of `key` changed to `display` (typed characters drawn as the mask). */
  readonly editValue: (key: string, display: string) => void;
  readonly editName: (key: string, name: string) => void;
  readonly save: (key: string) => Promise<void>;
  readonly clear: (key: string, name: string) => Promise<void>;
}

const START: SecretsState = {
  status: "idle",
  rows: [],
  values: {},
  names: {},
  notice: undefined,
  error: undefined,
};

/** The secrets packages ask for: entered, replaced and cleared, never read back. */
export function createPluginSecrets(
  source: PluginSecretsSource,
  config: () => PluginSecretsConfig,
): PluginSecrets {
  const state = createStore<SecretsState>(START);
  const patch = (next: Partial<SecretsState>): void => state.set((s) => ({ ...s, ...next }));
  const rowOf = (key: string): PluginSecretRow | undefined =>
    state.get().rows.find((row) => rowKey(row) === key);
  const settle = (row: PluginSecretRow, result: PluginSecretOutcome, notice: string): void => {
    if (!result.ok) return patch({ error: result.reason, notice: undefined });
    const key = rowKey(row);
    patch({
      rows: state
        .get()
        .rows.map((entry) => (rowKey(entry) === key ? { ...entry, names: result.names } : entry)),
      values: { ...state.get().values, [key]: "" },
      error: undefined,
      notice,
    });
  };
  let requests = 0;
  return {
    state,
    async refresh(notice) {
      const mine = ++requests;
      patch({ status: "loading", error: undefined });
      const listing = await source.list();
      // A slower, older answer must not replace the newest one.
      if (mine !== requests) return;
      if (!listing.ok) return patch({ status: "failed", rows: [], error: listing.reason });
      patch({ status: "ready", rows: listing.rows, ...(notice === undefined ? {} : { notice }) });
    },
    editValue(key, display) {
      const kept = state.get().values[key] ?? "";
      patch({
        values: { ...state.get().values, [key]: editMasked(kept, display, config().maskGlyph) },
      });
    },
    editName: (key, name) => patch({ names: { ...state.get().names, [key]: name } }),
    async save(key) {
      const row = rowOf(key);
      // A paste often carries a trailing newline or space that is not part of the secret.
      const value = (state.get().values[key] ?? "").trim();
      if (row === undefined || value === "") return;
      // The runtime's own rule (packages/runtime/src/plugins/backends/plugin-secrets.ts), checked here to say why.
      if (!/^[\x20-\x7e]{4,1024}$/u.test(value))
        return patch({ error: config().badValue, notice: undefined });
      const name = row.keyed ? (state.get().names[key] ?? "").trim() : "";
      if (row.keyed && name === "") return patch({ error: config().needName, notice: undefined });
      settle(row, await source.set(row, name, value), config().saved);
    },
    async clear(key, name) {
      const row = rowOf(key);
      if (row !== undefined) settle(row, await source.clear(row, name), config().cleared);
    },
  };
}
