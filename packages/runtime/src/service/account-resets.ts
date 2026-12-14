import { randomUUID } from "node:crypto";
import { bearerToken, type CredentialRecord } from "../providers/_shared/credentials.ts";
import type { ProviderAuth } from "../providers/_shared/provider-auth.ts";
import type { SavedResets, SpendOutcome, SpendParse } from "../providers/_shared/saved-resets.ts";
import {
  CEDAR,
  JUNIPER,
  claudeProfileRequest,
  claudeResetsRequest,
  claudeSpendRequest,
  parseClaudeOrganization,
  parseClaudeResets,
  parseClaudeSpend,
  type ClaudeProgram,
  type ClaudeProgramRead,
} from "../providers/anthropic/resets.ts";
import {
  codexResetsRequest,
  codexSpendRequest,
  parseCodexResets,
  parseCodexSpend,
} from "../providers/openai/resets.ts";

/** A failed saved-reset call; the message names the account and the provider's failure, never a credential. */
export class SavedResetError extends Error {
  constructor(accountId: string, failure: string) {
    super(`saved resets for ${accountId}: ${failure.slice(0, 120)}`);
    this.name = "SavedResetError";
  }
}

interface Wire {
  url: string;
  method?: "POST";
  headers: Record<string, string>;
  body?: string;
}

/**
 * Lists and spends an account's saved rate-limit resets with the account's own credential.
 * Spending only ever happens in `spend`; nothing here is reached except by a person's confirmed request.
 */
export class AccountResets {
  private readonly auth: ProviderAuth;
  private readonly fetcher: typeof fetch;
  constructor(auth: ProviderAuth, fetcher: typeof fetch) {
    this.auth = auth;
    this.fetcher = fetcher;
  }

  private account(accountId: string): { provider: "anthropic" | "openai-codex" } {
    const identity = this.auth.store.identities().find(({ id }) => id === accountId);
    if (!identity) throw new SavedResetError(accountId, "no such account");
    const { provider } = identity.binding;
    if (provider !== "anthropic" && provider !== "openai-codex")
      throw new SavedResetError(accountId, `${provider} has no saved resets`);
    return { provider };
  }

  /** One request; a GET whose OAuth token was rejected refreshes the token and repeats once. */
  private async send(
    accountId: string,
    build: (record: CredentialRecord, token: string) => Wire,
    signal: AbortSignal | undefined,
  ): Promise<{ status: number; json: unknown }> {
    let record = await this.auth.credential(accountId);
    for (let attempt = 0; ; attempt++) {
      const token = bearerToken(record.secret);
      if (token === undefined)
        throw new SavedResetError(accountId, "the account has no sign-in token");
      const wire = build(record, token);
      const timeout = AbortSignal.timeout(15_000);
      let response: Response;
      try {
        response = await this.fetcher(wire.url, {
          method: wire.method ?? "GET",
          redirect: "error",
          headers: wire.headers,
          ...(wire.body === undefined ? {} : { body: wire.body }),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch {
        throw new SavedResetError(accountId, signal?.aborted ? "cancelled" : "network error");
      }
      if (
        response.status === 401 &&
        wire.method === undefined &&
        attempt === 0 &&
        record.secret.type === "oauth"
      ) {
        void response.body?.cancel().catch(() => undefined);
        record = await this.auth.credential(accountId, token);
        continue;
      }
      let json: unknown;
      try {
        json = JSON.parse(await response.text());
      } catch {
        json = undefined;
      }
      return { status: response.status, json };
    }
  }

  private async claudeProgram(
    accountId: string,
    program: ClaudeProgram,
    signal: AbortSignal | undefined,
  ): Promise<ClaudeProgramRead> {
    const { status, json } = await this.send(
      accountId,
      (_, token) => claudeResetsRequest(token, program),
      signal,
    );
    return parseClaudeResets(program, status, json, Date.now());
  }

  private async claudeResets(
    accountId: string,
    signal: AbortSignal | undefined,
  ): Promise<SavedResets> {
    const first = await this.claudeProgram(accountId, CEDAR, signal);
    if (first.kind === "failed") throw new SavedResetError(accountId, first.code);
    if (first.kind === "not-offered") return { available: 0, credits: [] };
    if (first.kind === "answered" && first.resets.credits.length > 0) return first.resets;
    const second = await this.claudeProgram(accountId, JUNIPER, signal);
    if (second.kind === "failed") throw new SavedResetError(accountId, second.code);
    if (
      second.kind === "answered" &&
      (second.resets.credits.length > 0 || first.kind !== "answered")
    )
      return second.resets;
    if (first.kind === "answered") return first.resets;
    if (second.kind === "answered") return second.resets;
    if (second.kind === "unknown")
      throw new SavedResetError(accountId, "Claude did not report reset eligibility");
    return { available: 0, credits: [] };
  }

  async list(
    accountId: string,
    signal?: AbortSignal,
  ): Promise<SavedResets & { accountId: string; provider: string }> {
    const { provider } = this.account(accountId);
    if (provider === "anthropic")
      return { accountId, provider, ...(await this.claudeResets(accountId, signal)) };
    const { status, json } = await this.send(
      accountId,
      (record, token) => codexResetsRequest(token, record.binding.accountId),
      signal,
    );
    if (status < 200 || status >= 300) throw new SavedResetError(accountId, `http_${status}`);
    const resets = parseCodexResets(json);
    if (!resets) throw new SavedResetError(accountId, "malformed_response");
    return { accountId, provider, ...resets };
  }

  /** Spends exactly `creditId`; a provider answer outside the four known outcomes is a failure. */
  async spend(accountId: string, creditId: string, signal?: AbortSignal): Promise<SpendOutcome> {
    const { provider } = this.account(accountId);
    const requestId = randomUUID();
    let parsed: SpendParse;
    if (provider === "anthropic") {
      const listed = await this.claudeResets(accountId, signal);
      if (!listed.credits.some(({ id }) => id === creditId)) return "no_credit";
      const profile = await this.send(accountId, (_, token) => claudeProfileRequest(token), signal);
      const organization = parseClaudeOrganization(profile.json);
      if (organization === undefined)
        throw new SavedResetError(
          accountId,
          profile.status === 401 || profile.status === 403
            ? "auth_error"
            : "organization_unavailable",
        );
      const sent = await this.send(
        accountId,
        (_, token) => claudeSpendRequest(token, organization, creditId, requestId),
        signal,
      );
      parsed = parseClaudeSpend(sent.status, sent.json);
    } else {
      const sent = await this.send(
        accountId,
        (record, token) => codexSpendRequest(token, record.binding.accountId, creditId, requestId),
        signal,
      );
      parsed = parseCodexSpend(sent.status, sent.json);
    }
    if ("failure" in parsed) throw new SavedResetError(accountId, parsed.failure);
    return parsed.outcome;
  }
}
