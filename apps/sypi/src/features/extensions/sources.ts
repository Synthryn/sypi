import {
  extensionSourceList,
  type ExtensionSourcesConfig,
} from "../../config/domains/extension-sources.ts";
import {
  parseHostedIndex,
  type HostedIndex,
} from "../../../../../packages/runtime/src/plugins/index/schema.ts";
import {
  createSafeFetcher,
  validatePublicHttpsUrl,
} from "../../../../../packages/runtime/src/plugins/index/safe-fetch.ts";
import type { Settings } from "../../config/settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

// `.` and `..` would be read as path steps when the address is built.
const SHORT = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)([A-Za-z0-9._-]{1,100})$/u;

/** What a typed source stands for: an `owner/repo` becomes `shorthand`'s address, an https address stays. */
export function resolveSource(
  input: string,
  shorthand: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } {
  const typed = input.trim();
  const short = SHORT.exec(typed);
  const candidate =
    short === null ? typed : fill(shorthand, { owner: short[1] ?? "", repo: short[2] ?? "" });
  try {
    return { ok: true, url: validatePublicHttpsUrl(candidate).href };
  } catch (error) {
    const why = error instanceof Error ? error.message : "url-invalid";
    return {
      ok: false,
      reason: `Not a usable source (${why}): use owner/repo or an https address.`,
    };
  }
}

export interface SourceListing {
  readonly url: string;
  readonly revision: number;
  readonly entries: readonly {
    readonly id: string;
    readonly version: string;
    readonly description: string;
    readonly archiveUrl: string;
  }[];
}

export interface SourcesState {
  readonly draft: string;
  /** A source being looked at: `keep` when pressing Add would remember it, false when browsing one already kept. */
  readonly pending:
    | {
        readonly url: string;
        readonly keep: boolean;
        readonly status: "fetching" | "ready" | "failed";
        readonly listing?: SourceListing;
      }
    | undefined;
  readonly error: string | undefined;
  readonly notice: string | undefined;
}

export interface Sources {
  readonly state: Store<SourcesState>;
  readonly setDraft: (draft: string) => void;
  /** Fetch the typed source (one plain GET, started by this press) and show what it lists. */
  readonly review: () => Promise<void>;
  /** Fetch a kept source again to list its packages. */
  readonly browse: (url: string) => Promise<void>;
  /** Keep the source under review; only a fetched, parsed one can be kept. */
  readonly add: () => void;
  readonly cancel: () => void;
  readonly remove: (url: string) => void;
}

export type FetchIndex = (url: string, signal: AbortSignal) => Promise<HostedIndex>;

/** One GET of a static JSON index through the runtime's guarded fetcher: https, public addresses, bounded. */
export function fetchIndexOverHttps(): FetchIndex {
  const fetcher = createSafeFetcher();
  return async (url, signal) => {
    const response = await fetcher.fetchBytes(url, {
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 15_000,
      redirects: "same-origin",
      accept: "application/json",
      signal,
    });
    return parseHostedIndex(JSON.parse(new TextDecoder().decode(response.bytes)));
  };
}

/**
 * Writes the kept list to the layer that currently provides it, so a profile's own list is changed
 * and not hidden behind a global write that the profile layer would still outrank.
 */
export function saveSourceList(settings: Settings, urls: readonly string[]): boolean {
  const layer = settings.effective(extensionSourceList).source.layer;
  return settings.set(extensionSourceList, urls, layer === "default" ? "global" : layer).ok;
}

export function createSources(deps: {
  readonly text: () => ExtensionSourcesConfig;
  readonly fetchIndex: FetchIndex;
  /** Whether offline mode is on; no source is fetched then. */
  readonly offline: () => boolean;
  /** Remembers the kept list; false when it could not be written. */
  readonly save: (urls: readonly string[]) => boolean;
}): Sources {
  const state = createStore<SourcesState>({
    draft: "",
    pending: undefined,
    error: undefined,
    notice: undefined,
  });
  let abort: AbortController | undefined;
  const set = (change: Partial<SourcesState>): void => state.set((s) => ({ ...s, ...change }));
  const look = async (url: string, keep: boolean): Promise<void> => {
    abort?.abort();
    if (deps.offline())
      return set({
        pending: { url, keep, status: "failed" },
        error: "Cannot fetch a source: offline mode is on.",
        notice: undefined,
      });
    const mine = (abort = new AbortController());
    set({ pending: { url, keep, status: "fetching" }, error: undefined, notice: undefined });
    try {
      const index = await deps.fetchIndex(url, mine.signal);
      if (mine.signal.aborted) return;
      const listing: SourceListing = {
        url,
        revision: index.revision,
        entries: index.packages.map((p) => ({
          id: p.id,
          version: p.version,
          description: p.description,
          archiveUrl: p.artifactUrl,
        })),
      };
      set({ pending: { url, keep, status: "ready", listing } });
    } catch (error) {
      if (mine.signal.aborted) return;
      set({
        pending: { url, keep, status: "failed" },
        error: error instanceof Error ? error.message : "The source could not be read.",
      });
    }
  };
  return {
    state,
    setDraft: (draft) => set({ draft, error: undefined }),
    async review() {
      const resolved = resolveSource(state.get().draft, deps.text().shorthand);
      if (!resolved.ok) return set({ error: resolved.reason });
      return look(resolved.url, true);
    },
    browse: (url) => look(url, false),
    add() {
      const { pending } = state.get();
      if (pending?.keep !== true || pending.status !== "ready") return;
      const kept = deps.text().list;
      if (kept.includes(pending.url)) return set({ pending: undefined, draft: "" });
      if (!deps.save([...kept, pending.url]))
        return set({ error: "The source could not be saved." });
      set({
        pending: undefined,
        draft: "",
        notice: fill(deps.text().added, { url: pending.url }),
      });
    },
    cancel() {
      abort?.abort();
      set({ pending: undefined, error: undefined });
    },
    remove(url) {
      if (!deps.save(deps.text().list.filter((kept) => kept !== url)))
        set({ error: "The source could not be saved." });
      else if (state.get().pending?.url === url) set({ pending: undefined });
    },
  };
}
