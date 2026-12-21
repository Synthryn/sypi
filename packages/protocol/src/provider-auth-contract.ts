import { isRecord } from "./value-guards.ts";
const ACCOUNT_METHODS: readonly string[] = [
  "device",
  "long-lived",
  "builder",
  "google",
  "github",
  "idc",
];
interface ProviderAccountInput {
  provider: string;
  accountId: string;
  model: string;
  optionsJson: string;
  /**
   * `device`: sign in with a code typed on another device, for a provider that also has a browser sign-in.
   * `long-lived`: a one-year token that is never refreshed, for a provider whose usual sign-in refreshes.
   */
  method?: "device" | "long-lived" | "builder" | "google" | "github" | "idc";
}
export type ProviderAuthRequest =
  | { action: "list" }
  | { action: "begin"; account: ProviderAccountInput }
  | { action: "api-key"; account: ProviderAccountInput; apiKey: string }
  | { action: "finish"; loginId: string; code: string }
  | { action: "cancel"; loginId: string }
  | { action: "logout"; credentialId: string }
  /** The models this account's provider offers, with what the provider reports of each. */
  | { action: "models"; credentialId: string }
  /** Bind this account's stored credential to `model` too; the result names the new binding. */
  | { action: "use-model"; credentialId: string; model: string }
  /**
   * The user's providers file (`providers.customFile`): `status` reports it, `reload` reads it
   * again, `open` creates it empty when missing so an editor can open the reported path.
   */
  | { action: "custom-file"; operation: CustomFileOperation }
  /**
   * Managed install of a provider's own agent program. `install` and `update` carry the version and
   * checksum of the release the person was shown (`disclose`); without them nothing is downloaded.
   */
  | {
      action: "agent";
      provider: string;
      operation: AgentOperation;
      version: string;
      sha256: string;
    };
export const CUSTOM_FILE_OPERATIONS = ["status", "reload", "open"] as const;
export type CustomFileOperation = (typeof CUSTOM_FILE_OPERATIONS)[number];
/** What the providers file currently contributes; nothing here is a secret. */
export interface CustomFileStatus {
  enabled: boolean;
  path: string;
  /** Ids of the providers the file defines and the runtime accepted. */
  loaded: string[];
  /** Why an entry (or the file) was refused; the others still loaded. */
  problems: string[];
}
export const AGENT_OPERATIONS = ["status", "disclose", "install", "update", "remove"] as const;
export type AgentOperation = (typeof AGENT_OPERATIONS)[number];
/** What a person is told before a provider's agent program is downloaded and run. */
export interface AgentDisclosure {
  version: string;
  platform: string;
  sourceUrl: string;
  registryUrl: string;
  sizeBytes: number | null;
  sha256: string;
  verification: string;
  location: string;
  license: string;
  runs: string;
  executes: string;
}
export interface AgentState {
  state: "missing" | "installed";
  /** The installed release. */
  version?: string;
  /** What a person is told before approving a download; present for `disclose` and a refused install. */
  disclosure?: AgentDisclosure;
  /** Why the install did not happen. */
  reason?: string;
}
export interface ProviderAccountStatus {
  id: string;
  provider: string;
  accountId: string;
  model: string;
  billing: "subscription" | "API billing";
  /** The remote origin the person confirmed for this account, when it has one. */
  confirmed?: string;
}
/** One host a login picker can offer; additive to `providers`, never carries a secret. */
export interface ProviderCatalogueEntry {
  id: string;
  label: string;
  /**
   * `keyless` needs no key, `optional-key` accepts one (a keyed local server), `cloud` takes a
   * cloud credential (service account, role) instead of a pasted key, `login` only signs in through
   * the browser.
   */
  auth: "api-key" | "keyless" | "optional-key" | "cloud" | "login";
  /** Environment variables an account can take its key from, in order. */
  envKeys: string[];
  /** `offline-tested`: checked against fixtures only; `live-verified`: confirmed against the host. */
  status: "offline-tested" | "live-verified";
  quirks: string[];
  routable: boolean;
  /** Present when `routable` is false: why an account cannot be created yet. */
  refusal?: string;
  /** Account settings the client has to collect before the account can be created. */
  requires?: string[];
  /** Models the host offers before any account exists, best first; a sign-in picks its starting model from these. */
  models?: { id: string; name: string }[];
  /** Present when the host also offers a subscription sign-in: a device code, a browser code, or browser polling. */
  login?: "device-code" | "browser-code" | "browser-poll" | "agent";
}
/** One context window a model offers, with what it costs; prices are USD per million tokens, `null` without a listed price. */
export interface ContextWindowOption {
  tokens: number;
  inputPricePerMTok: number | null;
  outputPricePerMTok: number | null;
  /** True for the window used when nothing is chosen. */
  standard: boolean;
  note: string;
  /** False when the price of this window is vendor documentation and not in the provider's listing. */
  verified: boolean;
  /** Present for a window that costs more or whose price is unknown: shown before it is chosen. */
  warning?: string;
}
/** One selectable model of an account; `null` means the provider did not say. */
export interface ProviderModelSummary {
  id: string;
  name: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  tools: boolean | null;
  vision: boolean | null;
  reasoning: {
    efforts: string[];
    thinking: ("on" | "off")[];
    budget?: { min: number; max: number };
  } | null;
  /** USD per million tokens, when the provider publishes prices. */
  pricing: { input: number; output: number; cacheRead?: number } | null;
  /** ISO date (`YYYY-MM-DD`) the model was released, when a source said. */
  releaseDate?: string;
  /** Set when a source marks the model deprecated. */
  deprecated?: true;
  /** Set when the provider did not list this model: it is only the provider's default. */
  unlisted?: true;
  /** The windows the model offers, smallest first; the first is the standard one. Absent when the provider did not say. */
  contextWindowOptions?: ContextWindowOption[];
  /** The warning of the chosen window's option, when it has one. */
  contextWindowWarning?: string;
  /** The window the person chose for this model, when it is one of `contextWindowOptions` and so applies. */
  chosenContextWindow?: number;
  /** Input cost in USD of one request that fills the chosen window; `null` without a price. */
  fullWindowInputUsd?: number | null;
  /** Why a chosen window is not used: more than the model supports. */
  contextWindowRefused?: string;
  /** Service tiers the model takes (absent where the provider has none); `multiplier` is the price against standard, when known. */
  tiers?: { id: string; multiplier?: number }[];
  /** The tier a request to this model uses, when one is chosen and the model takes it. */
  chosenTier?: string;
  /** Why a chosen tier is not used: the model does not take it. */
  tierRefused?: string;
}
export interface ProviderAuthResult {
  accounts: ProviderAccountStatus[];
  providers: readonly string[];
  catalogue?: ProviderCatalogueEntry[];
  /** Answer to `models`, and to an `api-key` whose key the provider just accepted. */
  models?: ProviderModelSummary[];
  /** With `models`, when the account may use fewer models than its provider serves: why, and the ids left out. */
  narrowed?: { notice: string; models: string[] };
  /** Answer to `use-model`: the references `selectProviderBinding` takes. */
  selected?: { credentialReference: string; modelReference: string };
  /** `userCode` is set for a device login: the person types it at `url`, then finishes the login. */
  challenge?: { loginId: string; url: string; callbackListening: boolean; userCode?: string };
  /** Answer to `agent`. */
  agent?: AgentState;
  /** The providers file's state, with every answer. */
  customFile?: CustomFileStatus;
  /** Where secrets live; `warning` is present exactly when no OS secret store protects them. */
  storage?: { kind: "macos-keychain" | "libsecret" | "file"; warning?: string };
}
const nullable = (value: unknown, type: string): boolean => value === null || typeof value === type;
function parseModels(models: unknown): void {
  if (
    !Array.isArray(models) ||
    models.length > 2048 ||
    models.some((model: Record<string, unknown> | null) => {
      if (!model || typeof model !== "object") return true;
      const { reasoning, pricing } = model;
      return (
        typeof model["id"] !== "string" ||
        typeof model["name"] !== "string" ||
        !nullable(model["contextWindow"], "number") ||
        !nullable(model["maxOutputTokens"], "number") ||
        !nullable(model["tools"], "boolean") ||
        !nullable(model["vision"], "boolean") ||
        (reasoning !== null &&
          (!isRecord(reasoning) ||
            !Array.isArray(reasoning["efforts"]) ||
            !Array.isArray(reasoning["thinking"]))) ||
        (pricing !== null &&
          (!isRecord(pricing) ||
            typeof pricing["input"] !== "number" ||
            typeof pricing["output"] !== "number" ||
            (pricing["cacheRead"] !== undefined && typeof pricing["cacheRead"] !== "number")))
      );
    })
  )
    throw new Error("Invalid model list");
}
export function parseProviderAuthRequest(value: unknown): ProviderAuthRequest {
  if (!isRecord(value)) throw new Error("Invalid login request");
  const request = value;
  const action = request["action"];
  const fields =
    action === "list"
      ? ["action"]
      : action === "begin"
        ? ["action", "account"]
        : action === "api-key"
          ? ["action", "account", "apiKey"]
          : action === "finish"
            ? ["action", "loginId", "code"]
            : action === "cancel"
              ? ["action", "loginId"]
              : action === "logout" || action === "models"
                ? ["action", "credentialId"]
                : action === "use-model"
                  ? ["action", "credentialId", "model"]
                  : action === "agent"
                    ? ["action", "provider", "operation", "version", "sha256"]
                    : action === "custom-file"
                      ? ["action", "operation"]
                      : [];
  if (
    !fields.length ||
    Object.keys(request).length !== fields.length ||
    fields.some((field) => !Object.hasOwn(request, field))
  )
    throw new Error("Invalid login request");
  for (const field of fields.filter((name) => name !== "account"))
    if (typeof request[field] !== "string" || request[field].length > 16_384)
      throw new Error("Invalid login field");
  if (Object.hasOwn(request, "account")) {
    const account = request["account"];
    if (
      !isRecord(account) ||
      Object.keys(account).length !== (Object.hasOwn(account, "method") ? 5 : 4) ||
      !["provider", "accountId", "model", "optionsJson"].every(
        (field) => typeof account[field] === "string" && account[field].length <= 16_384,
      ) ||
      (Object.hasOwn(account, "method") &&
        !(typeof account["method"] === "string" && ACCOUNT_METHODS.includes(account["method"])))
    )
      throw new Error("Invalid account metadata");
  }
  if (
    action === "agent" &&
    !AGENT_OPERATIONS.some((operation) => operation === request["operation"])
  )
    throw new Error("Invalid login field");
  if (
    action === "custom-file" &&
    !CUSTOM_FILE_OPERATIONS.some((operation) => operation === request["operation"])
  )
    throw new Error("Invalid login field");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the action table above fixes every field's name and string type
  return request as unknown as ProviderAuthRequest;
}
export function parseProviderAuthResult(value: unknown): ProviderAuthResult {
  if (!value || typeof value !== "object") throw new Error("Invalid login result");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every field read below is re-checked for its type before use
  const result = value as ProviderAuthResult;
  if (
    !Array.isArray(result.accounts) ||
    result.accounts.length > 256 ||
    !Array.isArray(result.providers) ||
    !result.providers.every((provider) => typeof provider === "string" && provider.length <= 256) ||
    result.accounts.some(
      (account) =>
        !account ||
        ![account.id, account.provider, account.accountId, account.model].every(
          (field) => typeof field === "string" && field.length <= 256,
        ) ||
        !["subscription", "API billing"].includes(account.billing),
    )
  )
    throw new Error("Invalid account status");
  if (
    result.catalogue !== undefined &&
    (!Array.isArray(result.catalogue) ||
      result.catalogue.length > 256 ||
      result.catalogue.some(
        (entry) =>
          !entry ||
          typeof entry.id !== "string" ||
          typeof entry.label !== "string" ||
          !["api-key", "keyless", "optional-key", "cloud", "login"].includes(entry.auth) ||
          !["offline-tested", "live-verified"].includes(entry.status) ||
          typeof entry.routable !== "boolean" ||
          !Array.isArray(entry.envKeys) ||
          !Array.isArray(entry.quirks) ||
          (entry.requires !== undefined && !Array.isArray(entry.requires)) ||
          (entry.models !== undefined &&
            (!Array.isArray(entry.models) ||
              entry.models.length > 256 ||
              entry.models.some(
                (model) =>
                  !model ||
                  typeof model.id !== "string" ||
                  model.id.length > 256 ||
                  typeof model.name !== "string" ||
                  model.name.length > 256,
              ))) ||
          (entry.login !== undefined &&
            !["device-code", "browser-code", "browser-poll", "agent"].includes(entry.login)),
      ))
  )
    throw new Error("Invalid provider catalogue");
  if (
    result.storage !== undefined &&
    (!["macos-keychain", "libsecret", "file"].includes(result.storage.kind) ||
      (result.storage.warning !== undefined &&
        (typeof result.storage.warning !== "string" || result.storage.warning.length > 1024)))
  )
    throw new Error("Invalid credential storage status");
  if (
    result.agent !== undefined &&
    (!["missing", "installed"].includes(result.agent.state) ||
      (result.agent.state === "installed" && typeof result.agent.version !== "string"))
  )
    throw new Error("Invalid agent state");
  const file = result.customFile;
  if (
    file !== undefined &&
    (typeof file.enabled !== "boolean" ||
      typeof file.path !== "string" ||
      !Array.isArray(file.loaded) ||
      !Array.isArray(file.problems) ||
      ![...file.loaded, ...file.problems].every((item) => typeof item === "string"))
  )
    throw new Error("Invalid providers file status");
  if (result.models !== undefined) parseModels(result.models);
  if (
    result.narrowed !== undefined &&
    (!result.narrowed ||
      typeof result.narrowed.notice !== "string" ||
      result.narrowed.notice.length > 512 ||
      !Array.isArray(result.narrowed.models) ||
      result.narrowed.models.length > 8192 ||
      !result.narrowed.models.every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 256,
      ))
  )
    throw new Error("Invalid model narrowing");
  if (
    result.selected !== undefined &&
    (typeof result.selected.credentialReference !== "string" ||
      typeof result.selected.modelReference !== "string")
  )
    throw new Error("Invalid model binding");
  if (
    result.challenge &&
    (typeof result.challenge.loginId !== "string" ||
      typeof result.challenge.url !== "string" ||
      result.challenge.url.length > 8192 ||
      !/^https?:\/\//u.test(result.challenge.url) ||
      typeof result.challenge.callbackListening !== "boolean" ||
      (result.challenge.userCode !== undefined &&
        (typeof result.challenge.userCode !== "string" || result.challenge.userCode.length > 64)))
  )
    throw new Error("Invalid login challenge");
  return result;
}
