import { crawl4aiSearch } from "./crawl4ai.ts";
import { nativeSearch, nativeSearchRefusal } from "./native.ts";
import { ddgLiteSearch, ddgSearch, mojeekSearch, searxngSearch } from "./search.ts";
import type { SearchBackend, SearchBackendName } from "./index.ts";

export const SEARCH_BACKEND_NAMES: readonly SearchBackendName[] = [
  "native",
  "ddg",
  "ddg-lite",
  "mojeek",
  "searxng",
  "crawl4ai",
];

export function asSearchBackendName(value: unknown): SearchBackendName | undefined {
  return SEARCH_BACKEND_NAMES.find((name) => name === value);
}

export const SEARCH_BACKENDS: Record<SearchBackendName, SearchBackend> = {
  native: {
    name: "native",
    search: ({ query, limit, access, io, signal }) => {
      const refusal = nativeSearchRefusal(access);
      if (refusal !== undefined || access === undefined) {
        return Promise.reject(new Error(refusal ?? "no active model"));
      }
      return nativeSearch(query, limit, access, io, signal);
    },
  },
  ddg: {
    name: "ddg",
    search: ({ query, limit, io, signal }) => ddgSearch(query, limit, io, signal),
  },
  "ddg-lite": {
    name: "ddg-lite",
    search: ({ query, limit, io, signal }) => ddgLiteSearch(query, limit, io, signal),
  },
  mojeek: {
    name: "mojeek",
    search: ({ query, limit, io, signal }) => mojeekSearch(query, limit, io, signal),
  },
  searxng: {
    name: "searxng",
    search: ({ query, limit, config, io, signal }) => {
      if (config.searxngUrl === undefined) {
        return Promise.reject(
          new Error('backend "searxng" needs web.searxngUrl in the active profile'),
        );
      }
      return searxngSearch(query, limit, config.searxngUrl, io, signal);
    },
  },
  crawl4ai: {
    name: "crawl4ai",
    search: ({ query, limit, io, crawler, signal }) =>
      crawl4aiSearch(query, limit, io, crawler, signal),
  },
};
