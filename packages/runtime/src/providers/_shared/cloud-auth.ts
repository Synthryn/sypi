import { createHash, createPrivateKey, createSign } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { signAwsRequest, type AwsKeys } from "../amazon-bedrock/sigv4.ts";
import {
  assertCredentialSecret,
  type CloudProvider,
  type CredentialBinding,
  type CredentialSecret,
} from "./credentials.ts";

/** Azure OpenAI documents the Cognitive Services audience for Entra tokens. */
export const ENTRA_SCOPE = "https://cognitiveservices.azure.com/.default";
export const ENTRA_AUTHORITY = "https://login.microsoftonline.com";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const MAX_FILE_BYTES = 262_144;
const MAX_TOKEN_RESPONSE = 65_536;
const EARLY_EXPIRY_MS = 60_000;

/** Adapter kind that each cloud credential may be bound to. */
export const CLOUD_KIND: Record<CloudProvider, string> = {
  aws: "bedrock-converse",
  vertex: "generate-content",
  entra: "azure-responses",
};

export function cloudOf(secret: CredentialSecret): CloudProvider | undefined {
  switch (secret.type) {
    case "aws":
      return "aws";
    case "vertex-service-account":
      return "vertex";
    case "entra-client":
      return "entra";
    case "external":
      return secret.cloud;
    default:
      return undefined;
  }
}

export interface VertexRouting {
  readonly project: string;
  readonly location: string;
}

/** `vertex` is a SyPi routing namespace; the launcher only ever sees the provider namespace. */
export function splitCloudOptions(optionsJson: string | undefined): {
  providerOptionsJson: string | undefined;
  vertex: VertexRouting | undefined;
} {
  if (optionsJson === undefined) return { providerOptionsJson: undefined, vertex: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(optionsJson);
  } catch {
    throw new Error("Provider options must be valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Provider options must be an object");
  const { vertex, ...rest } = parsed as Record<string, unknown>;
  const routing = vertex === undefined ? undefined : vertexRouting(vertex);
  return {
    providerOptionsJson: Object.keys(rest).length === 0 ? undefined : JSON.stringify(rest),
    vertex: routing,
  };
}

function vertexRouting(value: unknown): VertexRouting {
  const fields = value as Record<string, unknown> | null;
  if (
    !fields ||
    typeof fields !== "object" ||
    Object.keys(fields).length !== 2 ||
    typeof fields["project"] !== "string" ||
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(fields["project"]) ||
    typeof fields["location"] !== "string" ||
    !/^(?:global|[a-z]+-[a-z]+\d+)$/u.test(fields["location"])
  )
    throw new Error("Vertex options require a valid project and location only");
  return { project: fields["project"], location: fields["location"] };
}

/** Cloud credentials only work with their own adapter, and routing only with Vertex. */
export function assertCloudBinding(
  binding: CredentialBinding,
  secret: CredentialSecret,
  vertex: VertexRouting | undefined,
): void {
  const cloud = cloudOf(secret);
  if (cloud === undefined) {
    if (vertex !== undefined) throw new Error("Vertex routing requires a Vertex credential");
    return;
  }
  if (binding.kind !== CLOUD_KIND[cloud])
    throw new Error(`${cloud} credentials require the ${CLOUD_KIND[cloud]} provider`);
  if ((cloud === "vertex") !== (vertex !== undefined))
    throw new Error("Vertex credentials require project/location routing options");
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
  return value as Record<string, unknown>;
}
const only = (fields: Record<string, unknown>, allowed: readonly string[]) => {
  if (Object.keys(fields).some((key) => !allowed.includes(key))) throw new Error("fields");
};
function externalSource(fields: Record<string, unknown>, cloud: CloudProvider): CredentialSecret {
  only(fields, ["source", "profile"]);
  const source = fields["source"];
  const profile = fields["profile"];
  if (
    (source !== "environment" && source !== "shared-config") ||
    (cloud === "entra" && source !== "environment") ||
    (profile !== undefined && (cloud !== "aws" || typeof profile !== "string"))
  )
    throw new Error("source");
  return {
    type: "external",
    cloud,
    source,
    ...(profile === undefined ? {} : { profile: profile as string }),
  };
}

const jwtPart = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function pkcs8Base64(pem: string): string {
  return createPrivateKey(pem).export({ type: "pkcs8", format: "der" }).toString("base64");
}

/**
 * A pasted credential for a cloud adapter kind. Returns undefined when the text is a plain API
 * key (the usual case), and throws on malformed cloud JSON without echoing its contents.
 */
export function parseCloudCredential(kind: string, text: string): CredentialSecret | undefined {
  const cloud = (Object.keys(CLOUD_KIND) as CloudProvider[]).find((c) => CLOUD_KIND[c] === kind);
  if (cloud === undefined || !text.trimStart().startsWith("{")) return undefined;
  try {
    const fields = object(JSON.parse(text));
    let secret: CredentialSecret;
    if (Object.hasOwn(fields, "source")) secret = externalSource(fields, cloud);
    else if (cloud === "aws") {
      only(fields, ["accessKeyId", "secretAccessKey", "sessionToken"]);
      secret = {
        type: "aws",
        accessKeyId: fields["accessKeyId"] as string,
        secretAccessKey: fields["secretAccessKey"] as string,
        ...(fields["sessionToken"] === undefined
          ? {}
          : { sessionToken: fields["sessionToken"] as string }),
      };
    } else if (cloud === "entra") {
      only(fields, ["tenantId", "clientId", "clientSecret"]);
      secret = {
        type: "entra-client",
        tenantId: fields["tenantId"] as string,
        clientId: fields["clientId"] as string,
        clientSecret: fields["clientSecret"] as string,
      };
    } else {
      if (fields["type"] !== "service_account") throw new Error("type");
      secret = {
        type: "vertex-service-account",
        clientEmail: fields["client_email"] as string,
        privateKey: pkcs8Base64(fields["private_key"] as string),
      };
    }
    assertCredentialSecret(secret);
    return secret;
  } catch {
    throw new Error("Invalid cloud credential (details withheld)");
  }
}

// ---- credential sources -------------------------------------------------------------------

export interface CloudEnvironment {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly readFile: (path: string) => string | undefined;
  readonly fetcher: typeof fetch;
  readonly clock: () => number;
}

function readBounded(path: string): string | undefined {
  try {
    if (statSync(path).size > MAX_FILE_BYTES) return undefined;
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** INI sections of an AWS shared file; `profile ` prefixes are stripped (config-file style). */
function iniSections(text: string | undefined): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;
  for (const raw of (text ?? "").split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[\s*(?:profile\s+)?([^\]\s]+)\s*\]$/u.exec(line);
    if (header) {
      current = sections.get(header[1] ?? "") ?? new Map<string, string>();
      sections.set(header[1] ?? "", current);
    } else if (current) {
      const at = line.indexOf("=");
      if (at > 0) current.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
    }
  }
  return sections;
}

type TokenGrant =
  | { url: string; form: Record<string, string> }
  | { url: string; jwt: { clientEmail: string; privateKey: string } };

interface Cached {
  readonly token: string;
  readonly expiresAt: number;
}

export class CloudCredentials {
  readonly #host: CloudEnvironment;
  readonly #tokens = new Map<string, Promise<Cached>>();
  constructor(host: Partial<CloudEnvironment> = {}) {
    this.#host = {
      env: host.env ?? process.env,
      home: host.home ?? homedir(),
      readFile: host.readFile ?? readBounded,
      fetcher: host.fetcher ?? fetch,
      clock: host.clock ?? Date.now,
    };
  }

  /** Static AWS keys from the credential itself, the environment or shared files. */
  awsKeys(secret: CredentialSecret): AwsKeys {
    if (secret.type === "aws") return secret;
    if (secret.type !== "external" || secret.cloud !== "aws")
      throw new Error("Not an AWS credential");
    const { env, home } = this.#host;
    let keys: Record<string, string | undefined>;
    if (secret.source === "environment") {
      keys = {
        aws_access_key_id: env["AWS_ACCESS_KEY_ID"],
        aws_secret_access_key: env["AWS_SECRET_ACCESS_KEY"],
        aws_session_token: env["AWS_SESSION_TOKEN"] || undefined,
      };
    } else {
      const profile = secret.profile ?? env["AWS_PROFILE"] ?? "default";
      const config = iniSections(
        this.#host.readFile(env["AWS_CONFIG_FILE"] ?? join(home, ".aws", "config")),
      ).get(profile);
      const shared = iniSections(
        this.#host.readFile(
          env["AWS_SHARED_CREDENTIALS_FILE"] ?? join(home, ".aws", "credentials"),
        ),
      ).get(profile);
      keys = { ...Object.fromEntries(config ?? []), ...Object.fromEntries(shared ?? []) };
    }
    const resolved: CredentialSecret = {
      type: "aws",
      accessKeyId: keys["aws_access_key_id"] ?? "",
      secretAccessKey: keys["aws_secret_access_key"] ?? "",
      ...(keys["aws_session_token"] ? { sessionToken: keys["aws_session_token"] } : {}),
    };
    try {
      assertCredentialSecret(resolved);
    } catch {
      throw new Error(`AWS credentials unavailable from ${secret.source} (details withheld)`);
    }
    return resolved as AwsKeys;
  }

  #grant(secret: CredentialSecret): TokenGrant {
    const { env, home } = this.#host;
    if (
      secret.type === "entra-client" ||
      (secret.type === "external" && secret.cloud === "entra")
    ) {
      const entra =
        secret.type === "entra-client"
          ? secret
          : {
              tenantId: env["AZURE_TENANT_ID"] ?? "",
              clientId: env["AZURE_CLIENT_ID"] ?? "",
              clientSecret: env["AZURE_CLIENT_SECRET"] ?? "",
            };
      assertCredentialSecret({ type: "entra-client", ...entra });
      return {
        url: `${ENTRA_AUTHORITY}/${entra.tenantId}/oauth2/v2.0/token`,
        form: {
          grant_type: "client_credentials",
          client_id: entra.clientId,
          client_secret: entra.clientSecret,
          scope: ENTRA_SCOPE,
        },
      };
    }
    if (secret.type === "vertex-service-account") return { url: GOOGLE_TOKEN_URL, jwt: secret };
    if (secret.type !== "external" || secret.cloud !== "vertex")
      throw new Error("Not a token-based cloud credential");
    const file =
      secret.source === "environment"
        ? env["GOOGLE_APPLICATION_CREDENTIALS"]
        : join(
            env["CLOUDSDK_CONFIG"] ?? join(home, ".config", "gcloud"),
            "application_default_credentials.json",
          );
    try {
      const text = file === undefined ? undefined : this.#host.readFile(file);
      const fields = object(JSON.parse(text ?? ""));
      if (fields["type"] === "service_account") {
        const privateKey = pkcs8Base64(fields["private_key"] as string);
        const clientEmail = fields["client_email"] as string;
        assertCredentialSecret({ type: "vertex-service-account", clientEmail, privateKey });
        return { url: GOOGLE_TOKEN_URL, jwt: { clientEmail, privateKey } };
      }
      if (fields["type"] !== "authorized_user") throw new Error("type");
      const form = {
        grant_type: "refresh_token",
        client_id: fields["client_id"] as string,
        client_secret: fields["client_secret"] as string,
        refresh_token: fields["refresh_token"] as string,
      };
      if (Object.values(form).some((value) => typeof value !== "string" || value === ""))
        throw new Error("fields");
      return { url: GOOGLE_TOKEN_URL, form };
    } catch {
      throw new Error(`Google credentials unavailable from ${secret.source} (details withheld)`);
    }
  }

  async #exchange(grant: TokenGrant): Promise<Cached> {
    const form =
      "form" in grant
        ? grant.form
        : {
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: this.#assertion(grant.jwt),
          };
    try {
      const response = await this.#host.fetcher(grant.url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      });
      if (!response.ok) throw new Error("status");
      const raw = await response.text();
      if (raw.length > MAX_TOKEN_RESPONSE) throw new Error("size");
      const body = object(JSON.parse(raw));
      const token = body["access_token"];
      const lifetime = Number(body["expires_in"]);
      if (
        typeof token !== "string" ||
        !/^[\x21-\x7e]{1,8192}$/u.test(token) ||
        !Number.isSafeInteger(lifetime) ||
        lifetime <= 0 ||
        lifetime > 86_400
      )
        throw new Error("shape");
      return { token, expiresAt: this.#host.clock() + lifetime * 1000 };
    } catch {
      throw new Error("Cloud token exchange failed (details withheld)");
    }
  }

  #assertion(jwt: { clientEmail: string; privateKey: string }): string {
    const now = Math.floor(this.#host.clock() / 1000);
    const unsigned = `${jwtPart({ alg: "RS256", typ: "JWT" })}.${jwtPart({
      iss: jwt.clientEmail,
      scope: GOOGLE_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: now,
      exp: now + 3600,
    })}`;
    const key = createPrivateKey({
      key: Buffer.from(jwt.privateKey, "base64"),
      format: "der",
      type: "pkcs8",
    });
    return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(key).toString("base64url")}`;
  }

  #key(grant: TokenGrant): string {
    return createHash("sha256").update(JSON.stringify(grant)).digest("hex");
  }

  /** Single-flight, cached bearer token for a Vertex or Entra credential. */
  async bearer(secret: CredentialSecret): Promise<string> {
    const grant = this.#grant(secret);
    const key = this.#key(grant);
    const existing = this.#tokens.get(key);
    if (existing) {
      const cached = await existing.catch(() => undefined);
      if (cached && cached.expiresAt > this.#host.clock() + EARLY_EXPIRY_MS) return cached.token;
      if (this.#tokens.get(key) === existing) this.#tokens.delete(key);
    }
    const fresh = this.#exchange(grant);
    this.#tokens.set(key, fresh);
    try {
      return (await fresh).token;
    } catch (error) {
      if (this.#tokens.get(key) === fresh) this.#tokens.delete(key);
      throw error;
    }
  }

  /** Drop the cached token after the service rejected it, so the next call re-exchanges. */
  invalidate(secret: CredentialSecret): void {
    this.#tokens.delete(this.#key(this.#grant(secret)));
  }
}

// ---- request authentication ---------------------------------------------------------------

export interface CloudRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: RequestInit["body"];
}

function bedrockRegion(binding: CredentialBinding): string {
  const options = splitCloudOptions(binding.optionsJson).providerOptionsJson;
  const region = (JSON.parse(options ?? "{}") as Record<string, Record<string, unknown>>)[
    "bedrock-converse"
  ]?.["region"];
  if (typeof region !== "string") throw new Error("Bedrock region is not configured");
  return region;
}

function azureHost(binding: CredentialBinding): string {
  const options = splitCloudOptions(binding.optionsJson).providerOptionsJson;
  const host = (JSON.parse(options ?? "{}") as Record<string, Record<string, unknown>>)[
    "azure-responses"
  ]?.["resourceHost"];
  if (typeof host !== "string") throw new Error("Azure resource host is not configured");
  return host.toLowerCase();
}

/**
 * Apply cloud authentication to an adapter request in place: SigV4 for Bedrock, a rerouted
 * bearer request for Vertex, a bearer token for Azure Entra. Only the destination configured on
 * the account is accepted, so a credential can never be redirected to another host.
 */
export async function authenticateCloudRequest(
  cloud: CloudCredentials,
  secret: CredentialSecret,
  binding: CredentialBinding,
  request: CloudRequest,
  now: Date,
): Promise<{ url: string; secrets: string[] }> {
  const provider = cloudOf(secret);
  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Cloud requests must use https");
  if (provider === "aws") {
    const region = bedrockRegion(binding);
    if (
      url.host !== `bedrock-runtime.${region}.amazonaws.com` ||
      request.method.toUpperCase() !== "POST" ||
      !(typeof request.body === "string" || request.body instanceof Uint8Array)
    )
      throw new Error("Bedrock request does not match the account region");
    const keys = cloud.awsKeys(secret);
    request.headers.delete("authorization");
    signAwsRequest({
      method: "POST",
      url,
      headers: request.headers,
      body: request.body,
      region,
      service: "bedrock",
      keys,
      now,
    });
    return {
      url: url.href,
      secrets: [keys.secretAccessKey, ...(keys.sessionToken ? [keys.sessionToken] : [])],
    };
  }
  if (provider === "vertex") {
    const routing = splitCloudOptions(binding.optionsJson).vertex;
    const model = /^\/v1beta\/models\/([A-Za-z0-9._-]+):streamGenerateContent$/u.exec(
      url.pathname,
    )?.[1];
    if (!routing || url.host !== "generativelanguage.googleapis.com" || model === undefined)
      throw new Error("Vertex request does not match the account routing");
    const token = await cloud.bearer(secret);
    request.headers.delete("x-goog-api-key");
    request.headers.set("authorization", `Bearer ${token}`);
    const host =
      routing.location === "global"
        ? "aiplatform.googleapis.com"
        : `${routing.location}-aiplatform.googleapis.com`;
    return {
      url: `https://${host}/v1/projects/${routing.project}/locations/${routing.location}/publishers/google/models/${model}:streamGenerateContent${url.search}`,
      secrets: [token],
    };
  }
  if (provider === "entra") {
    if (url.host.toLowerCase() !== azureHost(binding) || url.pathname !== "/openai/v1/responses")
      throw new Error("Azure request does not match the account resource");
    const token = await cloud.bearer(secret);
    request.headers.delete("api-key");
    request.headers.set("authorization", `Bearer ${token}`);
    return { url: url.href, secrets: [token] };
  }
  throw new Error("Not a cloud credential");
}
