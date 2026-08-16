import type { Api, CredentialInfo, Model } from "@synthryn/sypi-ai";
import { resolveCliModel } from "../core/model-resolver.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import type { Args } from "./args.ts";

export type CredentialPrintKind = "api_key" | "bearer_token";

const DEFAULT_BEARER_TOKEN_MIN_EXPIRY_MS = 30 * 60_000;

export interface CredentialPrintCommand {
  kind: CredentialPrintKind;
  args: string[];
  minExpiryMs?: number;
}

export class CredentialPrintError extends Error {}

function withoutGlobalProfile(args: readonly string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--profile") {
      index += 1;
      continue;
    }
    if (arg?.startsWith("--profile=")) continue;
    if (arg !== undefined) result.push(arg);
  }
  return result;
}

/**
 * Parse the small, extensible `sypi auth` command surface before normal startup.
 *
 * Every `auth` help form is answered upstream by `runAuthCommand`, which runs
 * first and returns before this dispatcher sees the frame; the manifest owns
 * that text. Only `print-api-key` and `print-bearer-token` reach here.
 */
export function parseCredentialPrintCommand(args: string[]): CredentialPrintCommand | undefined {
  const normalizedArgs = withoutGlobalProfile(args);
  if (normalizedArgs[0] !== "auth") return undefined;

  const kind =
    normalizedArgs[1] === "print-api-key"
      ? "api_key"
      : normalizedArgs[1] === "print-bearer-token"
        ? "bearer_token"
        : undefined;
  if (!kind) {
    throw new CredentialPrintError(
      `Unknown auth command "${normalizedArgs[1] ?? ""}". Use "sypi auth print-api-key" or "sypi auth print-bearer-token".`,
    );
  }

  const commandArgs: string[] = [];
  let minExpiryMs: number | undefined;
  for (let index = 2; index < normalizedArgs.length; index++) {
    const argument = normalizedArgs[index];
    if (argument === undefined) continue;
    if (argument !== "--min-expiry") {
      commandArgs.push(argument);
      continue;
    }
    if (kind !== "bearer_token") {
      throw new CredentialPrintError("--min-expiry is only supported by print-bearer-token");
    }
    const value = args[++index];
    const match = value ? /^(\d+)(ms|s|m|h)$/iu.exec(value) : undefined;
    if (!match) {
      throw new CredentialPrintError("--min-expiry must use a duration such as 30m or 1h");
    }
    const amount = Number(match[1]);
    const unit = match[2];
    minExpiryMs =
      amount * (unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000);
  }

  return minExpiryMs === undefined
    ? { kind, args: commandArgs }
    : { kind, args: commandArgs, minExpiryMs };
}

export function validateCredentialPrintArgs(args: Args): void {
  if (!args.model?.trim()) {
    throw new CredentialPrintError("Credential printing requires --model <model>");
  }
  if (args.apiKey !== undefined) {
    throw new CredentialPrintError(
      "Credential printing reads configured credentials; --api-key is not supported",
    );
  }
  if (args.messages.length > 0 || args.fileArgs.length > 0 || args.unknownFlags.size > 0) {
    throw new CredentialPrintError("Credential printing only accepts --provider and --model");
  }
}

/**
 * Resolve one request credential for a specific provider/model pair.
 *
 * This intentionally calls ModelRuntime.getAuth(), which refreshes and persists
 * OAuth credentials with less than five minutes remaining through the normal request-auth path.
 */
export async function resolveCredentialForPrint(
  args: Args,
  modelRuntime: ModelRuntime,
  kind: CredentialPrintKind,
  minExpiryMs?: number,
): Promise<string> {
  validateCredentialPrintArgs(args);
  const model = args.model;
  if (model === undefined) {
    throw new CredentialPrintError("Credential printing requires --model <model>");
  }

  const credentialTypes = new Map<string, CredentialInfo["type"]>(
    (await modelRuntime.listCredentials()).map((credential) => [
      credential.providerId,
      credential.type,
    ]),
  );
  const models: Model<Api>[] = [];
  if (args.provider) {
    const resolved = resolveCliModel({ cliProvider: args.provider, cliModel: model, modelRuntime });
    if (resolved.error || !resolved.model) {
      throw new CredentialPrintError(
        resolved.error ?? "Unable to resolve the requested provider/model",
      );
    }
    models.push(resolved.model);
  } else {
    for (const provider of modelRuntime.getProviders()) {
      if (!credentialTypes.has(provider.id)) continue;
      const resolved = resolveCliModel({ cliProvider: provider.id, cliModel: model, modelRuntime });
      if (
        resolved.model &&
        !resolved.error &&
        !resolved.warning?.includes("Using custom model id")
      ) {
        models.push(resolved.model);
      }
    }
    if (models.length === 0) {
      throw new CredentialPrintError(
        `Model "${model}" not found. Use --list-models to see available models.`,
      );
    }
  }

  const credentials: Array<{ providerId: string; value: string }> = [];
  for (const candidateModel of models) {
    const type = credentialTypes.get(candidateModel.provider);
    if (kind === "api_key" && type === "oauth") continue;
    if (kind === "bearer_token" && type !== "oauth") continue;

    const auth = await modelRuntime.getAuth(
      candidateModel,
      kind === "bearer_token"
        ? { minOAuthValidityMs: minExpiryMs ?? DEFAULT_BEARER_TOKEN_MIN_EXPIRY_MS }
        : undefined,
    );
    const authorization = Object.entries(auth?.auth.headers ?? {}).find(
      ([name]) => name.toLowerCase() === "authorization",
    )?.[1];
    const bearerToken =
      typeof authorization === "string" ? /^Bearer\s+(.+)$/iu.exec(authorization)?.[1] : undefined;
    const value = kind === "bearer_token" ? (auth?.auth.apiKey ?? bearerToken) : auth?.auth.apiKey;
    if (value) credentials.push({ providerId: candidateModel.provider, value });
  }

  if (credentials.length === 1) {
    const credential = credentials[0];
    if (credential) return credential.value;
  }
  if (credentials.length === 0) {
    const providerId = models[0]?.provider;
    const type = providerId ? credentialTypes.get(providerId) : undefined;
    if (args.provider && kind === "api_key" && type === "oauth") {
      throw new CredentialPrintError(
        `Provider "${providerId}" is configured with OAuth, not an API key`,
      );
    }
    if (args.provider && kind === "bearer_token" && type !== "oauth") {
      throw new CredentialPrintError(
        `Provider "${providerId}" is not configured with an OAuth bearer token`,
      );
    }
    throw new CredentialPrintError(
      `No usable ${kind === "api_key" ? "API key" : "OAuth bearer token"} is configured`,
    );
  }
  throw new CredentialPrintError(
    `Model "${model}" has multiple configured providers (${credentials.map(({ providerId }) => providerId).join(", ")}). Specify --provider.`,
  );
}
