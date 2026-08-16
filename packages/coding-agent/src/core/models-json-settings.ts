import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  isModelsJsonDocument,
  type ModelsJsonDocument,
  type ModelsJsonModel,
  type ModelsJsonModelOverride,
  type ModelsJsonProvider,
} from "./model-config.ts";
import { stripJsonComments } from "../utils/json.ts";

const PRESERVED_SECRET = "<preserved>";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneRecord(value: JsonRecord): JsonRecord {
  return structuredClone(value);
}

function isSensitiveHeader(name: string): boolean {
  return /(authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password)/iu.test(
    name,
  );
}

function redactHeaders(value: unknown): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, header]) => [
      name,
      isSensitiveHeader(name) ? PRESERVED_SECRET : header,
    ]),
  );
}

function redactModel(value: ModelsJsonModel): ModelsJsonModel {
  const model = cloneRecord(value);
  if ("headers" in model) model.headers = redactHeaders(model.headers);
  return model as unknown as ModelsJsonModel;
}

function redactOverride(value: ModelsJsonModelOverride): ModelsJsonModelOverride {
  const override = cloneRecord(value);
  if ("headers" in override) override.headers = redactHeaders(override.headers);
  return override as unknown as ModelsJsonModelOverride;
}

function redactProvider(value: ModelsJsonProvider): ModelsJsonProvider {
  const provider = cloneRecord(value);
  if ("apiKey" in provider) provider.apiKey = PRESERVED_SECRET;
  if ("headers" in provider) provider.headers = redactHeaders(provider.headers);
  if (Array.isArray(provider.models)) {
    provider.models = provider.models.map((model) =>
      isRecord(model) ? redactModel(model as unknown as ModelsJsonModel) : model,
    );
  }
  if (isRecord(provider.modelOverrides)) {
    provider.modelOverrides = Object.fromEntries(
      Object.entries(provider.modelOverrides).map(([id, override]) => [
        id,
        isRecord(override)
          ? redactOverride(override as unknown as ModelsJsonModelOverride)
          : override,
      ]),
    );
  }
  return provider as unknown as ModelsJsonProvider;
}

/** Remove credential values while keeping the model catalog editable. */
export function redactModelsJsonDocument(document: ModelsJsonDocument): ModelsJsonDocument {
  const next = cloneRecord(document);
  const providers = next.providers;
  if (isRecord(providers)) {
    next.providers = Object.fromEntries(
      Object.entries(providers).map(([id, provider]) => [
        id,
        isRecord(provider) ? redactProvider(provider as unknown as ModelsJsonProvider) : provider,
      ]),
    );
  }
  return next as unknown as ModelsJsonDocument;
}

function mergeHeaders(original: unknown, edited: unknown): unknown {
  if (!isRecord(edited)) return edited;
  const originalHeaders = isRecord(original) ? original : {};
  const merged: JsonRecord = {};
  for (const [name, value] of Object.entries(edited)) {
    if (isSensitiveHeader(name) && value === PRESERVED_SECRET) {
      const preserved = originalHeaders[name];
      if (preserved !== undefined) merged[name] = preserved;
      continue;
    }
    if (isSensitiveHeader(name)) {
      throw new Error(`models: ${name} is credential-bearing; use /login instead`);
    }
    merged[name] = value;
  }
  for (const [name, value] of Object.entries(originalHeaders)) {
    if (isSensitiveHeader(name) && !(name in merged)) merged[name] = value;
  }
  return merged;
}

function preservedSensitiveHeaders(value: unknown): JsonRecord | undefined {
  if (!isRecord(value)) return undefined;
  const preserved = Object.fromEntries(
    Object.entries(value).filter(([name]) => isSensitiveHeader(name)),
  );
  return Object.keys(preserved).length === 0 ? undefined : preserved;
}

function mergeModelSecrets(original: ModelsJsonModel, edited: ModelsJsonModel): ModelsJsonModel {
  const next = cloneRecord(edited);
  if ("headers" in next) {
    next.headers = mergeHeaders(original.headers, next.headers);
  } else if (original.headers !== undefined) {
    const preserved = preservedSensitiveHeaders(original.headers);
    if (preserved !== undefined) next.headers = preserved;
  }
  return next as unknown as ModelsJsonModel;
}

function mergeOverrideSecrets(
  original: ModelsJsonModelOverride,
  edited: ModelsJsonModelOverride,
): ModelsJsonModelOverride {
  const next = cloneRecord(edited);
  if ("headers" in next) {
    next.headers = mergeHeaders(original.headers, next.headers);
  } else if (original.headers !== undefined) {
    const preserved = preservedSensitiveHeaders(original.headers);
    if (preserved !== undefined) next.headers = preserved;
  }
  return next as unknown as ModelsJsonModelOverride;
}

function mergeProviderSecrets(
  original: ModelsJsonProvider | undefined,
  edited: ModelsJsonProvider,
): ModelsJsonProvider {
  const next = cloneRecord(edited);
  if ("apiKey" in next && next.apiKey !== PRESERVED_SECRET) {
    throw new Error("models: apiKey is credential-bearing; use /login instead");
  }
  if (original?.apiKey !== undefined) next.apiKey = original.apiKey;
  else delete next.apiKey;

  if ("headers" in next) {
    next.headers = mergeHeaders(original?.headers, next.headers);
  } else if (original?.headers !== undefined) {
    const preserved = preservedSensitiveHeaders(original.headers);
    if (preserved !== undefined) next.headers = preserved;
  }

  if (Array.isArray(next.models)) {
    const originalModels = new Map(
      (original?.models ?? []).map((model) => [model.id, model] as const),
    );
    next.models = next.models.map((model) => {
      if (!isRecord(model)) return model;
      const originalModel = originalModels.get(String(model.id));
      return originalModel === undefined
        ? model
        : mergeModelSecrets(originalModel, model as unknown as ModelsJsonModel);
    });
  }

  if (isRecord(next.modelOverrides)) {
    const originalOverrides = original?.modelOverrides ?? {};
    next.modelOverrides = Object.fromEntries(
      Object.entries(next.modelOverrides).map(([id, override]) => {
        const originalOverride = originalOverrides[id];
        return [
          id,
          isRecord(override) && originalOverride !== undefined
            ? mergeOverrideSecrets(originalOverride, override as unknown as ModelsJsonModelOverride)
            : override,
        ];
      }),
    );
  }
  return next as unknown as ModelsJsonProvider;
}

function parseModelsJson(content: string, path: string): ModelsJsonDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(content));
  } catch (error) {
    throw new Error(
      `models: could not parse models.json - ${error instanceof Error ? error.message : String(error)}\n\nfile: ${path}`,
      { cause: error },
    );
  }
  if (!isModelsJsonDocument(parsed)) {
    throw new Error(`models: invalid models.json schema\n\nfile: ${path}`);
  }
  return structuredClone(parsed);
}

/** Read models.json, accepting the comments and trailing commas runtime accepts. */
export function readModelsJsonDocument(path: string): ModelsJsonDocument {
  if (!existsSync(path)) return { providers: {} };
  return parseModelsJson(readFileSync(path, "utf-8"), path);
}

/** Read the non-secret projection shown by the settings editor. */
export function readEditableModelsJsonDocument(path: string): ModelsJsonDocument {
  return redactModelsJsonDocument(readModelsJsonDocument(path));
}

function writeAtomic(path: string, document: ModelsJsonDocument): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, {
      encoding: "utf-8",
      flag: "wx",
      mode: 0o600,
    });
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Save the edited projection while preserving all existing credentials. */
export function writeEditableModelsJsonDocument(path: string, document: ModelsJsonDocument): void {
  const original = readModelsJsonDocument(path);
  const providers = document.providers;
  const originalProviders = original.providers;
  const merged: ModelsJsonDocument = {
    ...structuredClone(document),
    providers: Object.fromEntries(
      Object.entries(providers).map(([id, provider]) => [
        id,
        mergeProviderSecrets(originalProviders[id], provider),
      ]),
    ),
  };
  if (!isModelsJsonDocument(merged)) {
    throw new Error("models: edited model catalog does not match models.json schema");
  }
  writeAtomic(path, merged);
}
