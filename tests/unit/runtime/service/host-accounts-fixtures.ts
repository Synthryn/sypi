import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";
import { afterAll } from "vitest";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

/** An account store over a throwaway directory and a fetcher that records what reaches the network. */
export function setup(
  respond: (seen: Seen, index: number) => Response | Promise<Response>,
  env: NodeJS.ProcessEnv = {},
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-host-accounts-"));
  temporaryRoots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const seen: Seen[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const entry = {
      url: input instanceof Request ? input.url : String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body:
        typeof init?.body === "string"
          ? init.body
          : init?.body instanceof Uint8Array
            ? Buffer.from(init.body).toString("base64")
            : "",
    };
    seen.push(entry);
    return respond(entry, seen.length - 1);
  };
  return {
    accounts: new ProviderAccounts(state, workspace, fetcher, undefined, env),
    seen,
  };
}
export type Box = ReturnType<typeof setup>;

export const FAR = Date.now() + 86_400_000;

/** Signs an account in as a finished browser or device login would have saved it. */
export function signIn(
  box: Box,
  input: { provider: string; accountId: string; model: string; optionsJson?: string },
  secret:
    | { type: "oauth"; accessToken: string; refreshToken: string; expiresAt: number }
    | { type: "api-key"; apiKey: string },
) {
  return box.accounts.auth.store.save(box.accounts.binding({ optionsJson: "", ...input }), secret);
}

export const sseOf = (events: readonly unknown[]): Response =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
