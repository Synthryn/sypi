import type { ImageContent } from "@synthryn/sypi-ai";

export type ComposerContextKind = "diff" | "diagnostics" | "clipboard" | "last-output" | "symbol";

export interface ComposerContextReferenceItem {
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly continuesInput?: boolean;
}

export const COMPOSER_CONTEXT_REFERENCES: readonly ComposerContextReferenceItem[] = [
  { value: "@diff", label: "diff", description: "attach the current working-tree diff" },
  {
    value: "@diagnostics",
    label: "diagnostics",
    description: "attach active startup diagnostics",
  },
  { value: "@clipboard", label: "clipboard", description: "attach clipboard text or image" },
  {
    value: "@last-output",
    label: "last output",
    description: "attach the latest shell or tool result",
  },
  {
    value: "@symbol:",
    label: "symbol:",
    description: "attach an indexed symbol through CodeGraph",
    continuesInput: true,
  },
];

export interface ResolvedComposerContext {
  readonly text: string;
  readonly images?: readonly ImageContent[];
}

export interface ComposerContextResolver {
  resolve(
    kind: ComposerContextKind,
    argument: string | undefined,
  ): Promise<ResolvedComposerContext>;
}

export interface ComposerContextError {
  readonly reference: string;
  readonly message: string;
}

export type ExpandComposerContextsResult =
  | { readonly ok: true; readonly text: string; readonly images: ImageContent[] }
  | { readonly ok: false; readonly errors: readonly ComposerContextError[] };

const CONTEXT_REFERENCE_PATTERN =
  /(^|\s)@(diff|diagnostics|clipboard|last-output|symbol:[^\s]*)(?=$|\s)/gu;
const MAX_CONTEXT_CHARACTERS = 100_000;

interface ParsedReference {
  readonly raw: string;
  readonly kind: ComposerContextKind;
  readonly argument?: string;
}

function parseReference(raw: string): ParsedReference {
  if (raw.startsWith("symbol:")) {
    const argument = raw.slice("symbol:".length);
    return {
      raw: `@${raw}`,
      kind: "symbol",
      ...(argument === "" ? {} : { argument }),
    };
  }
  switch (raw) {
    case "diff":
    case "diagnostics":
    case "clipboard":
    case "last-output":
      return { raw: `@${raw}`, kind: raw };
    default:
      throw new Error(`unsupported composer context: ${raw}`);
  }
}

function truncateContext(text: string): string {
  if (text.length <= MAX_CONTEXT_CHARACTERS) return text;
  const omitted = text.length - MAX_CONTEXT_CHARACTERS;
  return `${text.slice(0, MAX_CONTEXT_CHARACTERS)}\n[${omitted} characters omitted]`;
}

function contextBlock(reference: ParsedReference, text: string): string {
  const query = reference.kind === "symbol" ? `query: ${reference.argument ?? "unknown"}\n` : "";
  return `<context source="${reference.kind}">\n${query}${truncateContext(text)}\n</context>\n`;
}

/** Expand virtual `@` references before ordinary `@file` pinning runs. */
export async function expandComposerContexts(
  input: string,
  resolver: ComposerContextResolver,
): Promise<ExpandComposerContextsResult> {
  const references: ParsedReference[] = [];
  for (const match of input.matchAll(CONTEXT_REFERENCE_PATTERN)) {
    const token = match[2];
    if (token === undefined) continue;
    const parsed = parseReference(token);
    if (!references.some((candidate) => candidate.raw === parsed.raw)) references.push(parsed);
  }
  if (references.length === 0) return { ok: true, text: input, images: [] };

  const blocks: string[] = [];
  const images: ImageContent[] = [];
  for (const reference of references) {
    if (reference.kind === "symbol" && reference.argument === undefined) {
      return {
        ok: false,
        errors: [{ reference: reference.raw, message: "add a symbol name after @symbol:" }],
      };
    }
    try {
      const resolved = await resolver.resolve(reference.kind, reference.argument);
      blocks.push(contextBlock(reference, resolved.text));
      images.push(...(resolved.images ?? []));
    } catch (error: unknown) {
      return {
        ok: false,
        errors: [
          {
            reference: reference.raw,
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
  }

  const text = input.replace(CONTEXT_REFERENCE_PATTERN, (_match, leading: string) => leading);
  return { ok: true, text: `${blocks.join("")}${text.trimStart()}`, images };
}
