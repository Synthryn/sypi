import { createHash } from "node:crypto";
import type {
  SafeTransport,
  SafeTransportRequest,
} from "../../packages/runtime/src/plugins/index/safe-fetch.ts";

/** Local peer for index tests: URL → canned response, hostname → DNS answer. No sockets. */
export interface FakeResponse {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body?: string | Uint8Array;
  /** Stream this many zero bytes (after `body`) to exercise the byte budget. */
  readonly extraZeroBytes?: number;
}
export interface FakeNetwork {
  readonly requests: SafeTransportRequest[];
  readonly transport: SafeTransport;
  readonly resolver: (hostname: string) => Promise<{ address: string; family: number }[]>;
  readonly routes: Map<string, FakeResponse>;
  readonly dns: Map<string, string>;
}

export function createFakeNetwork(): FakeNetwork {
  const routes = new Map<string, FakeResponse>();
  const dns = new Map<string, string>();
  const requests: SafeTransportRequest[] = [];
  return {
    requests,
    routes,
    dns,
    resolver: async (hostname) => {
      const address = dns.get(hostname) ?? "93.184.216.34";
      return [{ address, family: address.includes(":") ? 6 : 4 }];
    },
    transport: async (request) => {
      requests.push(request);
      const route = routes.get(request.url.href);
      const body =
        typeof route?.body === "string" ? new TextEncoder().encode(route.body) : route?.body;
      const length = (body?.byteLength ?? 0) + (route?.extraZeroBytes ?? 0);
      return {
        status: route ? (route.status ?? 200) : 404,
        headers: {
          ...(route?.extraZeroBytes === undefined ? { "content-length": String(length) } : {}),
          ...route?.headers,
        },
        destroy: () => undefined,
        body: (async function* () {
          if (body) yield body;
          let remaining = route?.extraZeroBytes ?? 0;
          while (remaining > 0) {
            const size = Math.min(remaining, 64 * 1024);
            remaining -= size;
            yield new Uint8Array(size);
          }
        })(),
      };
    },
  };
}

export function sha256(bytes: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export const ORIGIN = "https://forge.example/acme/widget";
export function manifestFor(overrides: Record<string, unknown> = {}, identity = {}) {
  return {
    manifestVersion: 1,
    identity: {
      origin: ORIGIN,
      id: "widget",
      version: "1.0.0",
      digest: `sha256:${"0".repeat(64)}`,
      ...identity,
    },
    requestedCapabilities: ["state.read"],
    ...overrides,
  };
}
