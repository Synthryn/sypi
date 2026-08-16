import type { ImageContent, TextContent } from "@synthryn/sypi-ai/compat";
import { ToolResultRedactor } from "./tool-result-redaction.ts";
import {
  boundToolResultDetails,
  boundToolResultText,
  condenseMcpToolResult,
  condenseMysqlToolResult,
  condenseOversizedToolResult,
  condenseSwaggerToolResult,
  condenseToolResult,
  condenseWebToolResult,
  createToolResultSessionLedger,
  estimateToolResultTokens,
  normalizeToolResultText,
  readToolResultLimits,
  ToolResultReadCache,
  type ToolResultLedgerEntry,
  type ToolResultSessionLedger,
  ToolResultStateStore,
  toolResultTruncationNote,
} from "./tool-results.ts";

export interface AgentSessionToolResultPolicyOptions {
  cwd: string;
  agentDir: string;
  projectTrusted: () => boolean;
}

export interface FinalToolResultPolicyInput {
  toolName: string;
  toolInput: Readonly<Record<string, unknown>>;
  content: readonly (TextContent | ImageContent)[];
  details: unknown;
  isError: boolean;
  originalContent: readonly (TextContent | ImageContent)[];
}

export interface FinalToolResultPolicyResult {
  content: (TextContent | ImageContent)[];
  details: unknown;
  changed: boolean;
}

export class AgentSessionToolResultPolicy {
  private readonly options: AgentSessionToolResultPolicyOptions;
  private readonly stateStore: ToolResultStateStore;
  private readonly ledger: ToolResultSessionLedger = createToolResultSessionLedger();
  private readonly readCache = new ToolResultReadCache();
  private readonly redactor: ToolResultRedactor;

  constructor(options: AgentSessionToolResultPolicyOptions) {
    this.options = options;
    this.stateStore = new ToolResultStateStore(options.agentDir);
    this.redactor = new ToolResultRedactor(options.agentDir);
  }

  redactText(text: string): string {
    const block = this.redactor.apply({ content: [{ type: "text", text }] }).content[0];
    return block?.type === "text" ? block.text : "";
  }

  getLedger(): readonly ToolResultLedgerEntry[] {
    return this.ledger.snapshot();
  }

  clear(): void {
    this.readCache.clear();
  }

  apply(input: FinalToolResultPolicyInput): FinalToolResultPolicyResult {
    const redaction = this.redactor.apply({ content: input.content });
    const limits = readToolResultLimits({
      cwd: this.options.cwd,
      agentDir: this.options.agentDir,
      projectTrusted: this.options.projectTrusted(),
    });
    const textParts = redaction.content.filter((item): item is TextContent => item.type === "text");
    const receivedText = textParts.length === 1 ? textParts[0]?.text : undefined;
    const condensationText =
      textParts.length === 1 || textParts.length === redaction.content.length
        ? textParts.map((item) => item.text).join("\n")
        : undefined;
    const condensation = (() => {
      if (condensationText === undefined) return undefined;
      const specialized =
        condenseToolResult(input.toolName, condensationText, input.isError, limits) ??
        (input.toolName === "mcp" && input.toolInput["op"] === "call"
          ? condenseMcpToolResult(input.toolName, condensationText, limits)
          : undefined) ??
        condenseMysqlToolResult(input.toolName, condensationText, limits) ??
        condenseSwaggerToolResult(input.toolName, condensationText, limits) ??
        condenseWebToolResult(input.toolName, condensationText, limits);
      const generic = condenseOversizedToolResult(
        input.toolName,
        specialized?.text ?? condensationText,
      );
      if (specialized === undefined) return generic;
      if (generic === undefined) return specialized;
      return {
        text: generic.text,
        lossy: specialized.lossy || generic.lossy,
        notes: [...specialized.notes, ...generic.notes],
      };
    })();
    let condensationChanged = false;
    let condensationSpillPath: string | undefined;
    const policyContent: readonly (TextContent | ImageContent)[] = (() => {
      if (condensation === undefined || condensationText === undefined) return redaction.content;
      condensationChanged = true;
      let text = condensation.text;
      if (condensation.lossy) {
        if (Buffer.byteLength(condensationText, "utf8") > limits.hardResultBytes) {
          condensationSpillPath = this.stateStore.write(condensationText);
        }
        text = `${text}\n${toolResultTruncationNote(
          condensationText,
          text,
          condensation.notes,
          condensationSpillPath,
        )}`;
      }
      return redaction.content
        .filter((item) => item.type !== "text" || item === textParts[0])
        .map((item) => (item === textParts[0] ? { type: "text", text } : item));
    })();
    let textBounded = false;
    let textNormalized = false;
    let readCacheChanged = false;
    const content = policyContent.map((item): TextContent | ImageContent => {
      if (item.type !== "text") return item;
      const original = item.text;
      const normalized = normalizeToolResultText(original, input.isError);
      if (normalized !== original) textNormalized = true;
      const cached =
        receivedText === undefined
          ? undefined
          : this.readCache.apply({
              toolName: input.toolName,
              isError: input.isError,
              text: normalized,
              input: input.toolInput,
            });
      if (cached !== undefined) readCacheChanged = true;
      const policyText = cached ?? normalized;
      let spillPath: string | undefined;
      const bounded = boundToolResultText(policyText, limits.hardResultBytes, (removedBytes) => {
        spillPath ??= this.stateStore.write(policyText);
        const recovery =
          spillPath === undefined ? "re-run with narrower output" : `full output: ${spillPath}`;
        return `\n[sypi: ${removedBytes} bytes elided; ${recovery}]\n`;
      });
      if (!bounded.bounded) return policyText === original ? item : { ...item, text: policyText };
      textBounded = true;
      return { ...item, text: bounded.text };
    });
    const boundedDetails = boundToolResultDetails(input.details, limits.hardDetailsBytes);
    const originalText = input.originalContent
      .filter((item): item is TextContent => item.type === "text")
      .map((item) => item.text)
      .join("\n");
    const finalText = content
      .filter((item): item is TextContent => item.type === "text")
      .map((item) => item.text)
      .join("\n");
    this.ledger.record({
      toolName: input.toolName,
      originalTokens: estimateToolResultTokens(originalText),
      finalTokens: estimateToolResultTokens(finalText),
      lossy: textBounded || boundedDetails.bounded || originalText !== finalText,
    });
    return {
      content,
      details: boundedDetails.details,
      changed:
        redaction.changed ||
        condensationChanged ||
        readCacheChanged ||
        textNormalized ||
        textBounded ||
        boundedDetails.bounded,
    };
  }
}
