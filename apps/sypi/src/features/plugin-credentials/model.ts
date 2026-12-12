import type { PluginCredentialsConfig } from "../../config/domains/plugin-credentials.ts";
import {
  CREDENTIAL_SCHEMES,
  type CredentialOutcome,
  type CredentialScheme,
  type DestinationsSource,
} from "../../runtime/destinations.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { editMasked } from "../mcp/model.ts";

/** A credential reference some destination names, with what is known about its secret. */
export interface Reference {
  readonly reference: string;
  /** Ids of the destinations that use it. */
  readonly destinations: readonly string[];
  /** Whether a secret is saved; `undefined` while that is being read or the runtime would not say. */
  readonly stored: boolean | undefined;
}

export interface CredentialsState {
  /** Whether the full-screen sheet (palette) shows the tokens. */
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly references: readonly Reference[];
  /** What was typed per reference; kept here so it survives a redraw and is dropped once sent. */
  readonly drafts: Readonly<Record<string, string>>;
  readonly schemes: Readonly<Record<string, CredentialScheme>>;
  readonly notice: string | undefined;
  readonly error: string | undefined;
}

export interface Credentials {
  readonly state: Store<CredentialsState>;
  /** Reads the list again; `notice` is shown once the read succeeds, so a pressed Refresh visibly answers. */
  readonly refresh: (notice?: string) => Promise<void>;
  readonly open: () => Promise<void>;
  readonly close: () => void;
  /** The field of `reference` changed to `display` (secret characters drawn as the mask). */
  readonly edit: (reference: string, display: string) => void;
  readonly toggleScheme: (reference: string) => void;
  readonly save: (reference: string) => Promise<void>;
  readonly clear: (reference: string) => Promise<void>;
}

const UNSUPPORTED = "this runtime does not keep plugin tokens";

const START: CredentialsState = {
  open: false,
  status: "idle",
  references: [],
  drafts: {},
  schemes: {},
  notice: undefined,
  error: undefined,
};

/** The tokens the destinations ask for: set, replaced and cleared, never read back. */
export function createCredentials(
  source: DestinationsSource,
  config: () => PluginCredentialsConfig,
): Credentials {
  const state = createStore<CredentialsState>(START);
  const patch = (next: Partial<CredentialsState>): void => state.set((s) => ({ ...s, ...next }));
  const setStored = (reference: string, stored: boolean): void =>
    patch({
      references: state
        .get()
        .references.map((row) => (row.reference === reference ? { ...row, stored } : row)),
    });
  let requests = 0;
  async function refresh(notice?: string): Promise<void> {
    const mine = ++requests;
    patch({ status: "loading", error: undefined });
    const listing = await source.list();
    // A slower, older answer must not replace the newest one.
    if (mine !== requests) return;
    if (!listing.ok) {
      patch({
        status: "failed",
        references: [],
        error: listing.reason,
      });
      return;
    }
    const byReference = new Map<string, string[]>();
    for (const destination of listing.destinations) {
      const reference = destination.credentialReference;
      if (reference !== null)
        byReference.set(reference, [...(byReference.get(reference) ?? []), destination.id]);
    }
    const results = await Promise.all(
      [...byReference].map(async ([reference, destinations]) => ({
        reference,
        destinations,
        result: (await source.credentialStatus?.(reference)) ?? {
          ok: false as const,
          reason: UNSUPPORTED,
        },
      })),
    );
    if (mine !== requests) return;
    const refused = results.find(({ result }) => !result.ok)?.result;
    const references = results.map(
      ({ reference, destinations, result }): Reference => ({
        reference,
        destinations,
        stored: result.ok ? result.stored : undefined,
      }),
    );
    patch({
      status: refused === undefined ? "ready" : "failed",
      references: references.toSorted((a, b) => a.reference.localeCompare(b.reference)),
      error: refused !== undefined && !refused.ok ? refused.reason : undefined,
      ...(notice !== undefined && refused === undefined ? { notice } : {}),
    });
  }
  const run = async (
    reference: string,
    work: () => Promise<CredentialOutcome> | undefined,
    notice: string,
  ): Promise<void> => {
    const result = (await work()) ?? { ok: false as const, reason: UNSUPPORTED };
    if (!result.ok) return patch({ error: result.reason, notice: undefined });
    setStored(reference, result.stored);
    patch({ error: undefined, notice, drafts: { ...state.get().drafts, [reference]: "" } });
  };
  const schemeOf = (reference: string): CredentialScheme =>
    state.get().schemes[reference] ?? config().defaultScheme;
  return {
    state,
    refresh,
    async open() {
      // Open once the rows are there, so the first token field exists for the sheet's first focus.
      await refresh();
      patch({ open: true });
    },
    close: () => patch({ open: false }),
    edit(reference, display) {
      const kept = state.get().drafts[reference] ?? "";
      patch({
        drafts: {
          ...state.get().drafts,
          [reference]: editMasked(kept, display, config().maskGlyph),
        },
      });
    },
    toggleScheme(reference) {
      patch({
        schemes: {
          ...state.get().schemes,
          [reference]:
            CREDENTIAL_SCHEMES[
              (CREDENTIAL_SCHEMES.indexOf(schemeOf(reference)) + 1) % CREDENTIAL_SCHEMES.length
            ] ?? "token",
        },
      });
    },
    save(reference) {
      const value = state.get().drafts[reference] ?? "";
      if (value === "") return Promise.resolve();
      return run(
        reference,
        () => source.setCredential?.(reference, value, schemeOf(reference)),
        config().saved,
      );
    },
    clear: (reference) =>
      run(reference, () => source.clearCredential?.(reference), config().cleared),
  };
}
