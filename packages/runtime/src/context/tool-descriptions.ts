import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";

type FileToolName =
  | "read_skill_resource"
  | "read"
  | "edit"
  | "write"
  | "search"
  | "workspace_search"
  | "command";

export type FileToolDescriptions = Readonly<Partial<Record<FileToolName, string>>>;

const MAX_DESCRIPTION_LENGTH = 4_096;

function isPlainRecord(value: unknown): value is Record<PropertyKey, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

let overrides: FileToolDescriptions = Object.freeze(Object.create(null));

/** Descriptions the user wrote; they replace the provider's for the same tool. Set once at start. */
export function setToolDescriptionOverrides(value: unknown): void {
  overrides = Object.freeze(Object.create(null));
  overrides = captureFileToolDescriptions(value, "\0");
}

export function captureFileToolDescriptions(value: unknown, apiKey: string): FileToolDescriptions {
  if (value !== undefined && !isPlainRecord(value))
    throw new TypeError("runtime tool descriptions must be a plain object");

  const descriptions = Object.create(null) as Partial<Record<FileToolName, string>>;
  for (const key of Reflect.ownKeys(value ?? {})) {
    if (
      key !== "read_skill_resource" &&
      key !== "read" &&
      key !== "edit" &&
      key !== "write" &&
      key !== "search" &&
      key !== "workspace_search" &&
      key !== "command"
    ) {
      throw new TypeError("runtime tool descriptions contain an unsupported file tool");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("runtime tool descriptions must contain plain text values");
    }
    const description = descriptor.value;
    if (
      typeof description !== "string" ||
      description.length === 0 ||
      description.length > MAX_DESCRIPTION_LENGTH ||
      description.trim().length === 0 ||
      description.includes("\0")
    ) {
      throw new TypeError("runtime tool descriptions must be non-empty text within the size limit");
    }
    if (reflectsSelectedCredential(description, apiKey)) {
      throw new TypeError("runtime tool descriptions must not contain the selected credential");
    }
    descriptions[key] = description;
  }
  for (const [key, description] of Object.entries(overrides)) {
    if (reflectsSelectedCredential(description, apiKey)) {
      throw new TypeError("runtime tool descriptions must not contain the selected credential");
    }
    descriptions[key as FileToolName] = description;
  }
  return Object.freeze(descriptions);
}
