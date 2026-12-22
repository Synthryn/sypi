import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderAccounts } from "../../packages/runtime/src/service/provider-accounts.ts";
import { afterAll } from "vitest";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export interface SeenRequest {
  url: string;
  method: string;
  headers: Headers;
  body: string | undefined;
  signal: AbortSignal | undefined;
}

/** Offline account store plus a scripted network: nothing here touches a real provider. */
export function routeFixture(
  respond: (seen: SeenRequest, index: number) => Response | Promise<Response>,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-route-"));
  temporaryRoots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const seen: SeenRequest[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const entry: SeenRequest = {
      url: input instanceof Request ? input.url : String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : undefined,
      signal: init?.signal ?? undefined,
    };
    seen.push(entry);
    return respond(entry, seen.length - 1);
  };
  return {
    accounts: new ProviderAccounts(state, workspace, fetcher),
    seen,
    state,
    workspace,
    fetcher,
  };
}

export function sse(
  events: readonly (readonly [string, unknown])[],
  headers: Record<string, string> = {},
): Response {
  return new Response(
    events
      .map(([name, data]) => `event: ${name}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream", ...headers } },
  );
}

export function json(
  value: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(value), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** An unsigned token shaped like an identity token; claims are synthetic. */
export function fakeIdToken(claims: Record<string, unknown>): string {
  return `${part({ alg: "none" })}.${part(claims)}.`;
}

/** A stream that stays open after its first chunk, errors like a real fetch when aborted, and records cancellation. */
export function hangingStream(
  first: string,
  seen: SeenRequest,
): { response: Response; state: { cancelled: boolean } } {
  const state = { cancelled: false };
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(first));
        seen.signal?.addEventListener("abort", () =>
          controller.error(new DOMException("aborted", "AbortError")),
        );
      },
      cancel() {
        state.cancelled = true;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  return { response, state };
}
