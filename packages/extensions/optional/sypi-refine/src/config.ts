import type { ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface RefineModelSelection {
  readonly provider: string;
  readonly id: string;
}

export interface RefineConfig {
  readonly model?: RefineModelSelection;
  readonly issue?: string;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function validReferencePart(value: string, allowSlash: boolean): boolean {
  if (value === "" || /\s/u.test(value) || (!allowSlash && value.includes("/"))) return false;
  return !Array.from(value).some((character) => {
    const code = character.codePointAt(0);
    return (
      code === undefined ||
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    );
  });
}

/** Decode the profile-owned refine block without accepting partial model references. */
export function readRefineConfig(
  block: Readonly<Record<string, unknown>> | undefined,
): RefineConfig {
  const raw = block?.["model"];
  if (raw === undefined) return {};
  const model = asRecord(raw);
  const provider = model?.["provider"];
  const id = model?.["id"];
  const normalizedProvider = typeof provider === "string" ? provider.trim() : "";
  const normalizedId = typeof id === "string" ? id.trim() : "";
  if (!validReferencePart(normalizedProvider, false) || !validReferencePart(normalizedId, true)) {
    return { issue: "invalid refine.model; using the current session model" };
  }
  return { model: { provider: normalizedProvider, id: normalizedId } };
}

export function modelReference(selection: RefineModelSelection): string {
  return `${selection.provider}/${selection.id}`;
}

export function configuredModelLabel(block: Readonly<Record<string, unknown>> | undefined): string {
  const config = readRefineConfig(block);
  if (config.issue !== undefined) return "invalid; current session model";
  return config.model === undefined ? "current session model" : modelReference(config.model);
}

export type ParsedModelReference =
  | { readonly kind: "current" }
  | { readonly kind: "model"; readonly selection: RefineModelSelection }
  | { readonly kind: "invalid" };

export function parseModelReference(value: string): ParsedModelReference {
  const normalized = value.trim();
  const keyword = normalized.toLowerCase();
  if (keyword === "current" || keyword === "session") return { kind: "current" };
  const separator = normalized.indexOf("/");
  if (separator <= 0 || separator === normalized.length - 1) return { kind: "invalid" };
  const provider = normalized.slice(0, separator);
  const id = normalized.slice(separator + 1);
  if (!validReferencePart(provider, false) || !validReferencePart(id, true)) {
    return { kind: "invalid" };
  }
  return {
    kind: "model",
    selection: { provider, id },
  };
}

export function setConfiguredModel(
  ctx: Pick<ExtensionContext, "updateScopedSettings">,
  selection: RefineModelSelection | undefined,
): void {
  ctx.updateScopedSettings("refine", (current) => {
    const next: Record<string, unknown> = { ...current };
    if (selection === undefined) Reflect.deleteProperty(next, "model");
    else next["model"] = { provider: selection.provider, id: selection.id };
    return next;
  });
}
