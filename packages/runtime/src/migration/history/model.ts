import { createHash } from "node:crypto";

/**
 * Neutral, inert model of another product's conversation history. Parsers only read text;
 * nothing here runs tools, hooks, agents or plugins, and nothing is ever re-requested from a
 * provider. Provider-opaque state is represented by a marker, never carried over.
 */
export type HistoryProduct = "claude-code" | "codex" | "pi" | "oh-my-pi" | "opencode";

export interface HistoryDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly nodeId?: string;
}
export interface HistoryFormat {
  readonly name: string;
  /** Version recorded by the source itself, when it records one. */
  readonly version: string | null;
  /** `declared`: version read from the source. `shape-only`: matched by structure alone. */
  readonly certainty: "declared" | "shape-only";
}
export interface ImportedAttachment {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  /** `stored`: bytes were embedded in the source and copied. `missing`/`reference-only`: not copied. */
  readonly state: "stored" | "missing" | "reference-only";
  readonly sha256?: string;
  readonly size?: number;
  /** Parse-time only; persisted separately by content address, never in history.json. */
  readonly bytes?: Uint8Array;
}
export type ImportedPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "reasoning"; readonly text: string }
  | {
      readonly kind: "tool-call";
      readonly callId: string;
      readonly name: string;
      /** Inert JSON text of the recorded arguments. */
      readonly input: string;
    }
  | {
      readonly kind: "tool-result";
      readonly callId: string;
      readonly text: string;
      readonly status: "recorded" | "error";
    }
  | { readonly kind: "attachment"; readonly attachmentId: string }
  | {
      readonly kind: "nonportable";
      readonly provider: string;
      readonly label: string;
      readonly bytes: number;
    };
export interface ImportedNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly role: "user" | "assistant" | "tool-result" | "system";
  readonly timestamp: string | null;
  readonly parts: readonly ImportedPart[];
}
export interface ExecutableReference {
  readonly kind: "hook" | "agent" | "extension";
  readonly name: string;
  readonly occurrences: number;
  /** Always report-only: nothing is converted, enabled or installed automatically. */
  readonly proposal: string;
}
export interface UnresolvedToolCall {
  readonly nodeId: string;
  readonly callId: string;
  readonly name: string;
}
export interface ImportedSession {
  readonly product: HistoryProduct;
  readonly format: HistoryFormat;
  readonly sourceSessionId: string | null;
  readonly cwd: string | null;
  readonly startedAt: string | null;
  readonly nodes: readonly ImportedNode[];
  readonly attachments: readonly ImportedAttachment[];
  readonly executables: readonly ExecutableReference[];
  readonly unresolvedToolCalls: readonly UnresolvedToolCall[];
  readonly diagnostics: readonly HistoryDiagnostic[];
}

export const HISTORY_LIMITS = Object.freeze({
  sourceBytes: 64 * 1024 * 1024,
  lineBytes: 8 * 1024 * 1024,
  nodes: 100_000,
  partText: 64 * 1024,
  toolInput: 16 * 1024,
  attachmentBytes: 8 * 1024 * 1024,
  attachments: 512,
  diagnostics: 500,
});

export function sha256Hex(bytes: string | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Catalog ids come from the bundled optional-package catalog; none is installed by import. */
const OPTIONAL_PACKAGE_PROPOSALS: readonly { tools: RegExp; id: string; why: string }[] = [
  { tools: /^(?:task|subtask)$/iu, id: "subagents", why: "delegated sub-agent work" },
  { tools: /^(?:todo_?write|todo_?read|todo)$/iu, id: "plan", why: "planning checklists" },
  {
    tools: /^(?:web_?fetch|web_?search|websearch|webfetch|fetch)$/iu,
    id: "search-fetch",
    why: "web search and fetch",
  },
];

export function optionalPackageProposal(
  toolName: string,
): { id: string; text: string } | undefined {
  const match = OPTIONAL_PACKAGE_PROPOSALS.find((candidate) => candidate.tools.test(toolName));
  return (
    match && {
      id: match.id,
      text: `Optional package "${match.id}" (${match.why}) exists in the catalog; install it yourself from Plugins → Browse after review. Nothing was installed or enabled.`,
    }
  );
}

const NO_CONVERSION =
  "No automatic conversion: SyPi hooks and extensions are declared in a reviewed package manifest. The source definition was neither read nor executed; recreate it deliberately if you still want it.";

/** Accumulates one session; the single place diagnostics, caps and references are enforced. */
export class SessionBuilder {
  readonly nodes: ImportedNode[] = [];
  readonly attachments: ImportedAttachment[] = [];
  readonly diagnostics: HistoryDiagnostic[] = [];
  private readonly ids = new Set<string>();
  private readonly refs = new Map<string, ExecutableReference>();
  private readonly calls = new Map<string, UnresolvedToolCall>();
  private readonly resolved = new Set<string>();
  private readonly counters = new Map<string, number>();
  private attachmentSerial = 0;

  diagnose(code: string, message: string, nodeId?: string): void {
    if (this.diagnostics.length < HISTORY_LIMITS.diagnostics)
      this.diagnostics.push(nodeId === undefined ? { code, message } : { code, message, nodeId });
  }
  /** Count a repeated, uninteresting condition; reported once by `finish`. */
  count(code: string): void {
    this.counters.set(code, (this.counters.get(code) ?? 0) + 1);
  }
  cap(text: string, nodeId: string, limit: number = HISTORY_LIMITS.partText): string {
    if (text.length <= limit) return text;
    this.diagnose(
      "text-truncated",
      `A recorded text exceeded ${limit} characters and was cut.`,
      nodeId,
    );
    return text.slice(0, limit);
  }
  json(value: unknown, nodeId: string): string {
    let text: string;
    try {
      text = JSON.stringify(value) ?? "null";
    } catch {
      text = "null";
    }
    return this.cap(text, nodeId, HISTORY_LIMITS.toolInput);
  }
  addNode(node: ImportedNode): boolean {
    if (this.nodes.length >= HISTORY_LIMITS.nodes) {
      this.count("node-limit");
      return false;
    }
    if (this.ids.has(node.id)) {
      this.diagnose("duplicate-node", "A repeated record identity was skipped.", node.id);
      return false;
    }
    this.ids.add(node.id);
    this.nodes.push(node);
    for (const part of node.parts) {
      if (part.kind === "tool-call") {
        const key = part.callId;
        if (!this.resolved.has(key))
          this.calls.set(key, { nodeId: node.id, callId: part.callId, name: part.name });
      }
      if (part.kind === "tool-result") {
        this.resolved.add(part.callId);
        this.calls.delete(part.callId);
      }
    }
    return true;
  }
  /** Embedded bytes are copied (with a size cap); anything else stays a labeled reference. */
  attach(input: {
    name: string;
    mediaType: string;
    base64?: string | undefined;
    reference?: string | undefined;
    nodeId: string;
  }): ImportedPart {
    const id = `attachment-${++this.attachmentSerial}`;
    const name = input.name.slice(0, 256) || id;
    const mediaType = /^[\w.+-]+\/[\w.+-]+$/u.test(input.mediaType)
      ? input.mediaType
      : "application/octet-stream";
    if (this.attachments.length >= HISTORY_LIMITS.attachments) {
      this.attachments.push({ id, name, mediaType, state: "missing" });
      this.diagnose(
        "attachment-limit",
        "Attachment count limit reached; bytes not copied.",
        input.nodeId,
      );
      return { kind: "attachment", attachmentId: id };
    }
    if (input.base64 !== undefined && /^[A-Za-z0-9+/]*={0,2}$/u.test(input.base64)) {
      const bytes = Buffer.from(input.base64, "base64");
      if (bytes.byteLength > 0 && bytes.byteLength <= HISTORY_LIMITS.attachmentBytes) {
        this.attachments.push({
          id,
          name,
          mediaType,
          state: "stored",
          sha256: sha256Hex(bytes),
          size: bytes.byteLength,
          bytes: new Uint8Array(bytes),
        });
        return { kind: "attachment", attachmentId: id };
      }
      this.diagnose(
        "attachment-too-large",
        "Embedded attachment is empty or over the size cap; not copied.",
        input.nodeId,
      );
      this.attachments.push({ id, name, mediaType, state: "missing" });
      return { kind: "attachment", attachmentId: id };
    }
    this.attachments.push({
      id,
      name,
      mediaType,
      state: input.reference ? "reference-only" : "missing",
    });
    this.diagnose(
      input.reference ? "attachment-reference-only" : "attachment-missing",
      input.reference
        ? "The source points at an external file or URL; nothing was fetched or copied."
        : "The source records an attachment without its bytes; nothing was recovered.",
      input.nodeId,
    );
    return { kind: "attachment", attachmentId: id };
  }
  executable(kind: ExecutableReference["kind"], name: string, proposal?: string): void {
    const key = `${kind}\n${name}`;
    const clean = name.replace(/[^\w .:/@-]/gu, "?").slice(0, 128) || "unnamed";
    const existing = this.refs.get(key);
    this.refs.set(key, {
      kind,
      name: clean,
      occurrences: (existing?.occurrences ?? 0) + 1,
      proposal: proposal ?? NO_CONVERSION,
    });
  }
  /** Tool usage that maps to an optional package becomes a proposal; core tools need none. */
  toolSeen(name: string, agentName?: string): void {
    const proposal = optionalPackageProposal(name);
    if (!proposal) return;
    this.executable("agent", agentName ? `${name}:${agentName}` : name, proposal.text);
  }
  finish(
    input: Pick<ImportedSession, "product" | "format" | "sourceSessionId" | "cwd" | "startedAt">,
  ): ImportedSession {
    for (const [code, total] of this.counters)
      this.diagnose(code, `${total} record(s) of this kind were not imported.`);
    const unresolved = [...this.calls.values()];
    if (unresolved.length > 0)
      this.diagnose(
        "tool-result-missing",
        `${unresolved.length} tool call(s) have no recorded result; they were not re-run and no result was invented.`,
      );
    const known = new Set(this.nodes.map((node) => node.id));
    const nodes = this.nodes.map((node) => {
      if (node.parentId === null || known.has(node.parentId)) return node;
      this.diagnose(
        "parent-missing",
        "A record's parent is not in the source; it is a new root.",
        node.id,
      );
      return { ...node, parentId: null };
    });
    return {
      ...input,
      nodes,
      attachments: this.attachments,
      executables: [...this.refs.values()],
      unresolvedToolCalls: unresolved,
      diagnostics: this.diagnostics,
    };
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
export function isoOrNull(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value > 1e12 ? value : value * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Split JSONL under per-line and total caps; malformed lines are diagnosed, never thrown. */
export function* jsonLines(
  text: string,
  builder: SessionBuilder,
): Generator<{ line: number; value: Record<string, unknown> }> {
  let line = 0;
  for (const raw of text.split("\n")) {
    line++;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.length > HISTORY_LIMITS.lineBytes) {
      builder.count("line-too-large");
      continue;
    }
    try {
      const value: unknown = JSON.parse(trimmed);
      if (isRecord(value)) yield { line, value };
      else builder.count("line-not-object");
    } catch {
      builder.count("line-malformed");
    }
  }
}
