import { isDisplayableProviderModelIdentifier } from "../../../../protocol/src/provider-destination.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { captureLocalEndpoint } from "../_dialects/chat-completions-options.ts";
import type { ProviderModelInfo } from "../_shared/model-info.ts";
import { CUSTOM_PRESETS } from "./presets.ts";

/** The wire kinds a custom endpoint may speak; each maps to a dialect the runtime already has. */
const CUSTOM_KINDS = ["openai-compatible", "anthropic-compatible", "responses-compatible"] as const;
export type CustomKind = (typeof CUSTOM_KINDS)[number];

/** Where an entry's key comes from; the file never holds the key itself. */
export type CustomKeyRef =
  | { readonly env: string }
  /** `<provider>/<accountId>` of an API-key account already in the credential store. */
  | { readonly credential: string };

export interface CustomProviderEntry {
  readonly id: string;
  readonly label: string;
  readonly kind: CustomKind;
  readonly url: string;
  readonly key: CustomKeyRef | undefined;
  readonly cacheMarkers?: true;
  readonly models: readonly ProviderModelInfo[];
}

export interface ParsedCustomFile {
  readonly entries: readonly CustomProviderEntry[];
  /** One plain sentence per refused entry (or for an unreadable file); the rest still load. */
  readonly problems: readonly string[];
  /** Set when the file as a whole is refused, so there is no list to bring the accounts in line with. */
  readonly refused?: true;
}

export const MAX_FILE_BYTES = 262_144;
const MAX_ENTRIES = 64;
const MAX_MODELS = 256;
const ID = /^[a-z][a-z0-9-]{0,47}$/u;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
const SECRET_FIELDS = /^(?:api[-_]?key|key|token|secret|password|authorization|bearer|headers?)$/iu;

const KEY_HELP = 'use "key": {"env": "VARIABLE_NAME"} or {"credential": "<provider>/<account>"}';

function only(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const name of Object.keys(value))
    if (!allowed.includes(name))
      throw new Error(
        SECRET_FIELDS.test(name)
          ? `${where} has an inline secret field "${name}"; secrets are never read from this file, ${KEY_HELP}`
          : `${where} has an unknown field "${name}"`,
      );
}

function keyRef(value: unknown): CustomKeyRef | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string")
    throw new Error(
      `"key" is an inline secret; secrets are never read from this file, ${KEY_HELP}`,
    );
  if (!isRecord(value)) throw new Error(`"key" must be an object: ${KEY_HELP}`);
  only(value, ["env", "credential"], '"key"');
  const { env, credential } = value;
  if ((env === undefined) === (credential === undefined))
    throw new Error(`"key" needs exactly one of "env" or "credential": ${KEY_HELP}`);
  if (env !== undefined) {
    if (typeof env !== "string" || !ENV_NAME.test(env))
      throw new Error(
        '"key.env" must be an environment variable NAME (letters, digits, underscore), not a key',
      );
    return { env };
  }
  if (typeof credential !== "string" || !/^[a-z][a-z0-9-]*\/[\x21-\x7e]{1,255}$/u.test(credential))
    throw new Error('"key.credential" must look like "<provider>/<account>"');
  return { credential };
}

function number(value: unknown, name: string, positive: boolean): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || (positive ? value <= 0 : value < 0))
    throw new Error(`${name} must be a ${positive ? "positive" : "non-negative"} number`);
  return value;
}

function prices(raw: Record<string, unknown>, where: string, more: string[]) {
  const optional = ["cacheRead", "cacheWrite", "cacheWrite1h"] as const;
  only(raw, ["input", "output", ...optional, ...more], where);
  const read = (key: string) => number(raw[key], `${where.slice(0, -1)}.${key}"`, false);
  const input = read("input");
  const output = read("output");
  if (input === undefined || output === undefined)
    throw new Error(`${where} needs "input" and "output" (USD per million tokens)`);
  const cache: { cacheRead?: number; cacheWrite?: number; cacheWrite1h?: number } = {};
  for (const key of optional) {
    const rate = read(key);
    if (rate !== undefined) cache[key] = rate;
  }
  return { input, output, ...cache };
}

function model(value: unknown, at: number): ProviderModelInfo {
  const where = `model ${at}`;
  if (!isRecord(value)) throw new Error(`${where} must be an object`);
  only(value, ["id", "name", "contextWindow", "maxOutputTokens", "vision", "pricing"], where);
  const { id, name, vision, pricing } = value;
  if (!isDisplayableProviderModelIdentifier(id))
    throw new Error(`${where} needs an "id" of letters, digits and . _ : / + - (up to 128)`);
  if (name !== undefined && (typeof name !== "string" || name === "" || name.length > 128))
    throw new Error(`model "${id}": "name" must be a short text`);
  if (vision !== undefined && typeof vision !== "boolean")
    throw new Error(`model "${id}": "vision" must be true or false`);
  const context = number(value["contextWindow"], `model "${id}": "contextWindow"`, true);
  const output = number(value["maxOutputTokens"], `model "${id}": "maxOutputTokens"`, true);
  let price: ProviderModelInfo["pricing"] = null;
  if (pricing !== undefined) {
    if (!isRecord(pricing)) throw new Error(`model "${id}": "pricing" must be an object`);
    const { above, ...base } = pricing;
    price = prices(base, `model "${id}": "pricing"`, []);
    if (above !== undefined) {
      if (!isRecord(above)) throw new Error(`model "${id}": "pricing.above" must be an object`);
      const step = `model "${id}": "pricing.above"`;
      const size = number(above["tokens"], `${step}.tokens`, true);
      if (size === undefined) throw new Error(`${step} needs "tokens"`);
      price = { ...price, above: { ...prices(above, step, ["tokens"]), tokens: size } };
    }
  }
  return {
    id,
    name: name ?? id,
    contextWindow: context ?? null,
    maxOutputTokens: output ?? null,
    tools: true,
    vision: vision ?? null,
    reasoning: null,
    pricing: price,
    source: "provider-list",
  };
}

function entry(value: unknown, reserved: ReadonlySet<string>): CustomProviderEntry {
  if (!isRecord(value)) throw new Error("must be an object");
  only(value, ["id", "preset", "label", "kind", "url", "key", "models", "cacheMarkers"], "entry");
  const named = value["preset"];
  if (named !== undefined && (typeof named !== "string" || !Object.hasOwn(CUSTOM_PRESETS, named)))
    throw new Error(`"preset" must be one of ${Object.keys(CUSTOM_PRESETS).join(", ")}`);
  const preset = typeof named === "string" ? CUSTOM_PRESETS[named] : undefined;
  const id = value["id"] ?? named;
  const label = value["label"] ?? preset?.label;
  const kind = value["kind"] ?? preset?.kind;
  const url = value["url"] ?? preset?.url;
  const models = value["models"] ?? (preset === undefined ? undefined : [{ id: preset.model }]);
  if (typeof id !== "string" || !ID.test(id))
    throw new Error('"id" must be lowercase letters, digits and dashes, starting with a letter');
  if (reserved.has(id))
    throw new Error(`"${id}" is a built-in provider id; pick another id so it is not shadowed`);
  if (label !== undefined && (typeof label !== "string" || label === "" || label.length > 80))
    throw new Error('"label" must be a short text');
  const wire = CUSTOM_KINDS.find((known) => known === kind);
  if (wire === undefined) throw new Error(`"kind" must be one of ${CUSTOM_KINDS.join(", ")}`);
  let address: string;
  try {
    address = captureLocalEndpoint(url);
  } catch (error) {
    throw new Error(`"url": ${error instanceof Error ? error.message : "not acceptable"}`, {
      cause: error,
    });
  }
  const key = keyRef(value["key"]) ?? (preset?.env === undefined ? undefined : { env: preset.env });
  if (wire !== "openai-compatible" && key === undefined)
    throw new Error(`${wire} endpoints need a key reference: ${KEY_HELP}`);
  if (!Array.isArray(models) || models.length === 0 || models.length > MAX_MODELS)
    throw new Error(`"models" must list 1 to ${MAX_MODELS} models`);
  const markers = value["cacheMarkers"];
  if (markers !== undefined && typeof markers !== "boolean")
    throw new Error('"cacheMarkers" must be true or false');
  if (markers === true && wire !== "anthropic-compatible")
    throw new Error('"cacheMarkers" is for anthropic-compatible endpoints only');
  const listed = models.map((item: unknown, at) => model(item, at));
  const seen = new Set<string>();
  for (const { id: modelId } of listed) {
    if (seen.has(modelId)) throw new Error(`model "${modelId}" is listed twice`);
    seen.add(modelId);
  }
  return {
    id,
    label: label ?? id,
    kind: wire,
    url: address,
    key,
    models: listed,
    ...(markers === true ? { cacheMarkers: true as const } : {}),
  };
}

/** Validates the file's text; an entry that fails is reported by position and id and skipped. */
export function parseCustomProviders(
  text: string,
  reserved: ReadonlySet<string>,
): ParsedCustomFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return {
      entries: [],
      problems: [`not valid JSON: ${error instanceof Error ? error.message : "unreadable"}`],
      refused: true,
    };
  }
  if (!isRecord(json) || Object.keys(json).some((name) => name !== "providers"))
    return {
      entries: [],
      problems: ['the file must be an object with one field, "providers"'],
      refused: true,
    };
  const list = json["providers"];
  if (!Array.isArray(list) || list.length > MAX_ENTRIES)
    return {
      entries: [],
      problems: [`"providers" must be a list of up to ${MAX_ENTRIES} entries`],
      refused: true,
    };
  const entries: CustomProviderEntry[] = [];
  const problems: string[] = [];
  const ids = new Set<string>();
  list.forEach((item: unknown, at) => {
    const label = isRecord(item) ? (item["id"] ?? item["preset"]) : undefined;
    const name = typeof label === "string" ? ` "${label}"` : "";
    try {
      const parsed = entry(item, reserved);
      if (ids.has(parsed.id)) throw new Error(`"${parsed.id}" is already used by an earlier entry`);
      ids.add(parsed.id);
      entries.push(parsed);
    } catch (error) {
      problems.push(
        `providers[${at}]${name} skipped: ${error instanceof Error ? error.message : "invalid"}`,
      );
    }
  });
  return { entries, problems };
}
