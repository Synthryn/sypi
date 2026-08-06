// NEVER convert to top-level imports - breaks browser/Vite builds.
// The import() type annotations and "node:" + name specifier concatenation are
// deliberate: they keep node builtins out of browser bundles. Renamed lazy
// bindings (existsSyncFn etc.) carry the same lazy-load intent as the previous
// underscore-prefixed names.
// oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
let existsSyncFn: typeof import("node:fs").existsSync | null = null;
// oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
let homedirFn: typeof import("node:os").homedir | null = null;
// oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
let joinFn: typeof import("node:path").join | null = null;

type DynamicImport = (specifier: string) => Promise<unknown>;

const dynamicImport: DynamicImport = (specifier) => import(specifier);
// oxlint-disable-next-line no-useless-concat -- concatenation defeats bundler static specifier resolution
const NODE_FS_SPECIFIER = "node:" + "fs";
// oxlint-disable-next-line no-useless-concat -- concatenation defeats bundler static specifier resolution
const NODE_OS_SPECIFIER = "node:" + "os";
// oxlint-disable-next-line no-useless-concat -- concatenation defeats bundler static specifier resolution
const NODE_PATH_SPECIFIER = "node:" + "path";

// Eagerly load in Node.js/Bun environment only
if (typeof process !== "undefined" && (process.versions?.node || process.versions?.bun)) {
  void dynamicImport(NODE_FS_SPECIFIER)
    .then((m) => {
      // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
      existsSyncFn = (m as typeof import("node:fs")).existsSync;
      return undefined;
    })
    .catch(() => {
      // fs unavailable in this runtime; ADC detection degrades to false
    });
  void dynamicImport(NODE_OS_SPECIFIER)
    .then((m) => {
      // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
      homedirFn = (m as typeof import("node:os")).homedir;
      return undefined;
    })
    .catch(() => {
      // os unavailable in this runtime; ADC detection degrades to false
    });
  void dynamicImport(NODE_PATH_SPECIFIER)
    .then((m) => {
      // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
      joinFn = (m as typeof import("node:path")).join;
      return undefined;
    })
    .catch(() => {
      // path unavailable in this runtime; ADC detection degrades to false
    });
}

import type { KnownProvider, ProviderEnv } from "./types.ts";
import { getProviderEnvValue } from "./utils/provider-env.ts";

export const ANTHROPIC_AUTH_TOKEN_ENV = "ANTHROPIC_AUTH_TOKEN";
export const ANTHROPIC_API_KEY_ENV = "ANTHROPIC_API_KEY";

let cachedVertexAdcCredentialsExists: boolean | null = null;

function hasVertexAdcCredentials(env?: ProviderEnv): boolean {
  const explicitCredentialsPath = env?.GOOGLE_APPLICATION_CREDENTIALS;
  if (explicitCredentialsPath) {
    return existsSyncFn ? existsSyncFn(explicitCredentialsPath) : false;
  }

  if (cachedVertexAdcCredentialsExists === null) {
    // If node modules haven't loaded yet (async import race at startup),
    // return false WITHOUT caching so the next call retries once they're ready.
    // Only cache false permanently in a browser environment where fs is never available.
    if (!existsSyncFn || !homedirFn || !joinFn) {
      const isNode =
        typeof process !== "undefined" && (process.versions?.node || process.versions?.bun);
      if (!isNode) {
        // Definitively in a browser — safe to cache false permanently
        cachedVertexAdcCredentialsExists = false;
      }
      return false;
    }

    // Check GOOGLE_APPLICATION_CREDENTIALS env var first (standard way)
    const gacPath = getProviderEnvValue("GOOGLE_APPLICATION_CREDENTIALS", env);
    if (gacPath) {
      cachedVertexAdcCredentialsExists = existsSyncFn(gacPath);
    } else {
      // Fall back to default ADC path (lazy evaluation)
      cachedVertexAdcCredentialsExists = existsSyncFn(
        joinFn(homedirFn(), ".config", "gcloud", "application_default_credentials.json"),
      );
    }
  }
  return cachedVertexAdcCredentialsExists;
}

function getApiKeyEnvVars(provider: string): readonly string[] | undefined {
  if (provider === "github-copilot") {
    return ["COPILOT_GITHUB_TOKEN"];
  }

  // ANTHROPIC_AUTH_TOKEN participates in env discovery/status, but
  // getEnvApiKey() skips it because requests must pass it as Authorization: Bearer.
  if (provider === "anthropic") {
    return [ANTHROPIC_AUTH_TOKEN_ENV, ANTHROPIC_API_KEY_ENV];
  }

  const envMap: Record<string, string> = {
    "ant-ling": "ANT_LING_API_KEY",
    "qwen-token-plan": "QWEN_TOKEN_PLAN_API_KEY",
    "qwen-token-plan-cn": "QWEN_TOKEN_PLAN_CN_API_KEY",
    openai: "OPENAI_API_KEY",
    "azure-openai-responses": "AZURE_OPENAI_API_KEY",
    nvidia: "NVIDIA_API_KEY",
    deepseek: "DEEPSEEK_API_KEY",
    google: "GEMINI_API_KEY",
    "google-vertex": "GOOGLE_CLOUD_API_KEY",
    groq: "GROQ_API_KEY",
    cerebras: "CEREBRAS_API_KEY",
    xai: "XAI_API_KEY",
    radius: "RADIUS_API_KEY",
    openrouter: "OPENROUTER_API_KEY",
    "vercel-ai-gateway": "AI_GATEWAY_API_KEY",
    zai: "ZAI_API_KEY",
    "zai-coding-cn": "ZAI_CODING_CN_API_KEY",
    mistral: "MISTRAL_API_KEY",
    minimax: "MINIMAX_API_KEY",
    "minimax-cn": "MINIMAX_CN_API_KEY",
    moonshotai: "MOONSHOT_API_KEY",
    // A key is issued by one endpoint and is not valid at the other, so the
    // China provider reads its own variable and never falls back to the
    // global one. Sharing a variable would send a global key to api.moonshot.cn.
    "moonshotai-cn": "MOONSHOT_CN_API_KEY",
    huggingface: "HF_TOKEN",
    fireworks: "FIREWORKS_API_KEY",
    together: "TOGETHER_API_KEY",
    opencode: "OPENCODE_API_KEY",
    "opencode-go": "OPENCODE_API_KEY",
    "kimi-coding": "KIMI_API_KEY",
    "cloudflare-workers-ai": "CLOUDFLARE_API_KEY",
    "cloudflare-ai-gateway": "CLOUDFLARE_API_KEY",
    xiaomi: "XIAOMI_API_KEY",
    "xiaomi-token-plan-cn": "XIAOMI_TOKEN_PLAN_CN_API_KEY",
    "xiaomi-token-plan-ams": "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
    "xiaomi-token-plan-sgp": "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  };

  const envVar = envMap[provider];
  return envVar ? [envVar] : undefined;
}

/**
 * Find configured environment variables that can provide an API key for a provider.
 *
 * This only reports actual API key variables. It intentionally excludes ambient
 * credential sources such as AWS profiles, AWS IAM credentials, and Google
 * Application Default Credentials.
 */
export function findEnvKeys(provider: KnownProvider, env?: ProviderEnv): string[] | undefined;
export function findEnvKeys(provider: string, env?: ProviderEnv): string[] | undefined;
export function findEnvKeys(provider: string, env?: ProviderEnv): string[] | undefined {
  const envVars = getApiKeyEnvVars(provider);
  if (!envVars) return undefined;

  const found = envVars.filter((envVar) => !!getProviderEnvValue(envVar, env));
  return found.length > 0 ? found : undefined;
}

/**
 * What the environment can offer for a provider.
 *
 * `ambient` means the provider authenticates from credentials outside the
 * environment — Google Application Default Credentials, an AWS profile or role
 * — which the provider SDK reads for itself. There is no key to pass along, and
 * no caller may substitute one.
 */
export type EnvAuth =
  | { readonly kind: "api-key"; readonly apiKey: string }
  | { readonly kind: "ambient" }
  | { readonly kind: "none" };

/**
 * Resolve how a provider would authenticate from the environment: an API key
 * read from a known variable, ambient credentials, or nothing.
 *
 * Will not resolve API keys for providers that require OAuth tokens.
 */
export function resolveEnvAuth(provider: KnownProvider, env?: ProviderEnv): EnvAuth;
export function resolveEnvAuth(provider: string, env?: ProviderEnv): EnvAuth;
export function resolveEnvAuth(provider: string, env?: ProviderEnv): EnvAuth {
  const envKeys = findEnvKeys(provider, env);
  if (envKeys?.[0]) {
    const apiKeyEnv =
      provider === "anthropic"
        ? envKeys.find((key) => key !== ANTHROPIC_AUTH_TOKEN_ENV)
        : envKeys[0];
    if (apiKeyEnv) {
      const apiKey = getProviderEnvValue(apiKeyEnv, env);
      return apiKey ? { kind: "api-key", apiKey } : { kind: "none" };
    }
  }

  // Vertex AI supports either an explicit API key or Application Default Credentials.
  // Auth is configured via `gcloud auth application-default login`.
  if (provider === "google-vertex") {
    const hasCredentials = hasVertexAdcCredentials(env);
    const hasProject = !!(
      getProviderEnvValue("GOOGLE_CLOUD_PROJECT", env) || getProviderEnvValue("GCLOUD_PROJECT", env)
    );
    const hasLocation = !!getProviderEnvValue("GOOGLE_CLOUD_LOCATION", env);

    if (hasCredentials && hasProject && hasLocation) {
      return { kind: "ambient" };
    }
  }

  if (provider === "amazon-bedrock") {
    // Amazon Bedrock supports multiple credential sources:
    // 1. AWS_PROFILE - named profile from ~/.aws/credentials
    // 2. AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY - standard IAM keys
    // 3. AWS_BEARER_TOKEN_BEDROCK - Bedrock bearer token
    // 4. AWS_CONTAINER_CREDENTIALS_RELATIVE_URI - ECS task roles
    // 5. AWS_CONTAINER_CREDENTIALS_FULL_URI - ECS task roles (full URI)
    // 6. AWS_WEB_IDENTITY_TOKEN_FILE - IRSA (IAM Roles for Service Accounts)
    if (
      getProviderEnvValue("AWS_PROFILE", env) ||
      (getProviderEnvValue("AWS_ACCESS_KEY_ID", env) &&
        getProviderEnvValue("AWS_SECRET_ACCESS_KEY", env)) ||
      getProviderEnvValue("AWS_BEARER_TOKEN_BEDROCK", env) ||
      getProviderEnvValue("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI", env) ||
      getProviderEnvValue("AWS_CONTAINER_CREDENTIALS_FULL_URI", env) ||
      getProviderEnvValue("AWS_WEB_IDENTITY_TOKEN_FILE", env)
    ) {
      return { kind: "ambient" };
    }
  }

  return { kind: "none" };
}

/**
 * Get API key for provider from known environment variables, e.g. OPENAI_API_KEY.
 *
 * Undefined when nothing is configured and when the provider authenticates
 * ambiently: that case has no key, so it is reported by {@link resolveEnvAuth}
 * rather than by a string a caller could send as a credential.
 */
export function getEnvApiKey(provider: KnownProvider, env?: ProviderEnv): string | undefined;
export function getEnvApiKey(provider: string, env?: ProviderEnv): string | undefined;
export function getEnvApiKey(provider: string, env?: ProviderEnv): string | undefined {
  const auth = resolveEnvAuth(provider, env);
  return auth.kind === "api-key" ? auth.apiKey : undefined;
}
