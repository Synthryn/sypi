import type { HttpRequest, HttpResponse, Transport } from "./http.ts";

/** Seconds a cached read is served as is, and seconds it may still be served while it refreshes. */
export interface CachePolicy {
  readonly softTtlSeconds: number;
  readonly hardTtlSeconds: number;
}
interface Entry {
  readonly at: number;
  readonly response: HttpResponse;
  refreshing: boolean;
}

/** Response bytes kept in all; the oldest reads go first. */
const BUDGET_BYTES = 32 * 1024 * 1024;

/**
 * Answers repeated GitHub reads from memory. A read younger than the soft TTL is served as is; one
 * past it but younger than the hard TTL is served while a fresh copy is fetched behind it. Any write
 * drops every cached read, since it may have changed what they show.
 */
export class ReadCache {
  private readonly entries = new Map<string, Entry>();
  private bytes = 0;
  constructor(private readonly now: () => number = Date.now) {}

  wrap(transport: Transport, policy: CachePolicy, scope: string): Transport {
    return async (request) => {
      if (request.method !== "GET") {
        this.clear();
        return transport(request);
      }
      const key = JSON.stringify([
        scope,
        request.path,
        request.query,
        request.accept,
        request.limit,
      ]);
      const entry = this.entries.get(key);
      const age = entry === undefined ? Infinity : (this.now() - entry.at) / 1000;
      if (entry !== undefined && age < policy.hardTtlSeconds) {
        if (age >= policy.softTtlSeconds && !entry.refreshing) {
          entry.refreshing = true;
          void this.fetch(transport, request, key).catch(() => {
            entry.refreshing = false;
          });
        }
        return entry.response;
      }
      return this.fetch(transport, request, key);
    };
  }

  private async fetch(transport: Transport, request: HttpRequest, key: string) {
    const response = await transport(request);
    this.drop(key);
    if (response.status === 200 && response.withheld === undefined) {
      this.entries.set(key, { at: this.now(), response, refreshing: false });
      this.bytes += response.body.length;
      for (const old of this.entries.keys()) {
        if (this.bytes <= BUDGET_BYTES) break;
        this.drop(old);
      }
    }
    return response;
  }
  private drop(key: string) {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.bytes -= entry.response.body.length;
    this.entries.delete(key);
  }
  private clear() {
    this.entries.clear();
    this.bytes = 0;
  }
}
