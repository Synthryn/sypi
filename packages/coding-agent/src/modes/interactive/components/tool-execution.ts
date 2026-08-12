import {
  type Component,
  Container,
  getCapabilities,
  getImageDimensions,
  Image,
  Spacer,
  Text,
  type TUI,
} from "@synthryn/sypi-tui";
import type {
  AgentToolResult,
  ToolDefinition,
  ToolRenderContext,
} from "../../../core/extensions/types.ts";
import { createBuiltInRendererDefinitions, type ToolName } from "../../../core/tools/index.ts";
import { getTextOutput as getRenderedTextOutput } from "../../../core/tools/render-utils.ts";
import {
  ActivityService,
  toolActivity,
  type ActivityDeclaration,
} from "../../../core/tui/activity.ts";
import {
  genericToolCard,
  genericToolResultPreview,
  readToolCardDuration,
  renderToolCardFrame,
  stampToolCardStart,
  toolCardRenderers,
  type ToolCardSpec,
  type ToolCardRenderers,
} from "../../../core/tui/tool-card.ts";
import { builtInToolCardSpec } from "../../../core/tui/built-in-tool-card.ts";
import { bindTheme } from "../../../core/tui/span.ts";
import { convertToPng } from "../../../utils/image-convert.ts";
import { stripAnsi } from "../../../utils/ansi.ts";
import { theme } from "../theme/theme.ts";

// Erased ToolDefinition shape: concrete ToolDefinitions (varying TParams/TDetails/TState) are only
// mutually assignable through an erased shape, and the core alias AnyToolDefinition is not exported.
// eslint-disable-next-line typescript/no-explicit-any -- the erased type arguments must be any
type AnyErasedToolDefinition = ToolDefinition<any, any>;

export interface ToolExecutionOptions {
  showImages?: boolean;
  imageWidthCells?: number;
  imageMemoryBudgetBytes?: number;
}

/** Bound renderer-owned image payloads; newest images retain inline priority. */
export const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

const GENERIC_TARGET_KEYS = [
  "path",
  "file_path",
  "command",
  "query",
  "url",
  "op",
  "name",
  "input",
] as const;

function compactTargetValue(value: string): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  return normalized.length > 160 ? `${normalized.slice(0, 157)}…` : normalized;
}

function genericToolTarget(args: unknown): string {
  if (typeof args === "string") return args.replace(/\s+/gu, " ").trim();
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    if (args === undefined || args === null) return "";
    if (typeof args === "number" || typeof args === "boolean" || typeof args === "bigint") {
      return String(args);
    }
    return Array.isArray(args) ? `${args.length} values` : "";
  }

  const record = args as Record<string, unknown>;
  const patch = record["patch"];
  if (typeof patch === "string" && patch.trim() !== "") {
    const paths = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gmu)].map((match) =>
      match[1]?.trim(),
    );
    const shownPaths = paths.filter((path): path is string => path !== undefined).slice(0, 2);
    if (shownPaths.length > 0) {
      const suffix =
        paths.length > shownPaths.length ? ` +${paths.length - shownPaths.length}` : "";
      return `patch · ${shownPaths.join(", ")}${suffix}`;
    }
    return "patch";
  }
  const fields: string[] = [];
  const seen = new Set<string>();
  for (const key of GENERIC_TARGET_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      const normalized = compactTargetValue(value);
      fields.push(
        key === "op"
          ? `${key}:${normalized}`
          : key === "command"
            ? normalized
            : `${key}=${normalized}`,
      );
      seen.add(key);
    } else if (typeof value === "number" || typeof value === "boolean") {
      fields.push(`${key}=${String(value)}`);
      seen.add(key);
    }
  }
  for (const [key, value] of Object.entries(record)) {
    if (seen.has(key) || fields.length >= 4) continue;
    if (typeof value === "string" && value.trim() !== "") {
      fields.push(`${key}=${compactTargetValue(value)}`);
      seen.add(key);
    } else if (Array.isArray(value)) {
      fields.push(`${key}=${value.length} items`);
      seen.add(key);
    } else if (typeof value === "number" || typeof value === "boolean") {
      fields.push(`${key}=${String(value)}`);
      seen.add(key);
    }
  }
  return fields.join(" · ");
}

function definitionCardSpec(
  definition: AnyErasedToolDefinition | undefined,
): ToolCardSpec | undefined {
  if (definition === undefined || typeof definition !== "object") return undefined;
  const candidate = (definition as unknown as { readonly spec?: unknown }).spec;
  if (typeof candidate !== "object" || candidate === null) return undefined;
  const record = candidate as Record<string, unknown>;
  return typeof record["target"] === "function" &&
    typeof record["summarize"] === "function" &&
    typeof record["expand"] === "function"
    ? (candidate as ToolCardSpec)
    : undefined;
}

export class ToolExecutionComponent extends Container {
  private selfRenderContainer: Container;
  private callRendererComponent: Component | undefined;
  private resultRendererComponent: Component | undefined;
  private rendererState: Record<string, unknown> = {};
  private imageComponents: Image[] = [];
  private imageSpacers: Spacer[] = [];
  private toolName: string;
  private toolCallId: string;
  private args: Record<string, unknown>;
  private expanded = false;
  private showImages: boolean;
  private imageWidthCells: number;
  private imageMemoryBudgetBytes: number;
  private isPartial = true;
  private toolDefinition: AnyErasedToolDefinition | undefined;
  private builtInToolDefinition: AnyErasedToolDefinition | undefined;
  private genericCardRenderers: ToolCardRenderers | undefined;
  private cardSpec: ToolCardRenderers["spec"];
  private ui: TUI;
  private cwd: string;
  private executionStarted = false;
  private argsComplete = false;
  private result?: {
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    isError: boolean;
    details?: unknown;
  };
  private cachedCardResultText?: { readonly result: object; readonly text: string };
  private cachedCardSummary?: { readonly result: object; readonly summary: string };
  private convertedImages: Map<number, { data: string; mimeType: string }> = new Map();
  private convertingImageIndexes = new Set<number>();
  private failedImageIndexes = new Set<number>();

  constructor(
    toolName: string,
    toolCallId: string,
    args: Record<string, unknown>,
    options: ToolExecutionOptions = {},
    toolDefinition: AnyErasedToolDefinition | undefined,
    ui: TUI,
    cwd: string,
  ) {
    super();
    this.toolName = toolName;
    this.toolCallId = toolCallId;
    this.args = args;
    this.toolDefinition = toolDefinition;
    this.builtInToolDefinition = createBuiltInRendererDefinitions(cwd)[toolName as ToolName];
    if (this.getCallRenderer() === undefined && this.getResultRenderer() === undefined) {
      this.genericCardRenderers = toolCardRenderers(
        toolName,
        genericToolCard({
          target: genericToolTarget,
          alwaysShowExpandHint: true,
          collapse: genericToolResultPreview,
        }),
        new ActivityService(),
      );
    }
    const definitionSpec = definitionCardSpec(this.toolDefinition);
    this.cardSpec =
      this.genericCardRenderers?.spec ??
      definitionSpec ??
      builtInToolCardSpec(toolName, cwd) ??
      genericToolCard({ target: genericToolTarget, alwaysShowExpandHint: true });
    this.showImages = options.showImages ?? true;
    this.imageWidthCells = options.imageWidthCells ?? 60;
    this.imageMemoryBudgetBytes = Math.max(
      0,
      Math.floor(options.imageMemoryBudgetBytes ?? MAX_INLINE_IMAGE_BYTES),
    );
    this.ui = ui;
    this.cwd = cwd;

    this.selfRenderContainer = new Container();
    this.addChild(this.selfRenderContainer);

    this.updateDisplay();
  }

  // An extension's renderer wins over the built-in one for the same tool.
  private getCallRenderer(): AnyErasedToolDefinition["renderCall"] | undefined {
    return this.toolDefinition?.renderCall ?? this.builtInToolDefinition?.renderCall;
  }

  private getResultRenderer(): AnyErasedToolDefinition["renderResult"] | undefined {
    return this.toolDefinition?.renderResult ?? this.builtInToolDefinition?.renderResult;
  }

  private getActivity(): ActivityDeclaration | undefined {
    return (
      this.toolDefinition?.activity ??
      this.builtInToolDefinition?.activity ??
      (this.genericCardRenderers === undefined
        ? undefined
        : { verb: "running", subject: genericToolTarget })
    );
  }

  private beginActivity(): void {
    const declaration = this.getActivity();
    if (declaration === undefined) return;
    toolActivity.declare(this.toolName, declaration);
    toolActivity.begin(this.toolCallId, this.toolName, this.args);
  }

  private getRenderContext(lastComponent: Component | undefined): ToolRenderContext {
    return {
      args: this.args,
      toolCallId: this.toolCallId,
      invalidate: () => {
        this.invalidate();
        this.ui.requestRender();
      },
      lastComponent,
      state: this.rendererState,
      cwd: this.cwd,
      executionStarted: this.executionStarted,
      argsComplete: this.argsComplete,
      isPartial: this.isPartial,
      expanded: this.expanded,
      showImages: this.showImages,
      isError: this.result?.isError ?? false,
    };
  }

  private createCallFallback(): Component {
    return new Text(theme.fg("muted", "working …"), 0, 0);
  }

  private createResultFallback(): Component | undefined {
    const output = this.getTextOutput();
    return new Text(
      output
        ? theme.fg("toolOutput", output)
        : theme.fg("muted", this.result?.isError ? "failed" : "done"),
      0,
      0,
    );
  }

  updateArgs(args: Record<string, unknown>): void {
    this.args = args;
    if (this.executionStarted) toolActivity.update(this.toolCallId, args);
    this.updateDisplay();
  }

  markExecutionStarted(): void {
    this.executionStarted = true;
    this.beginActivity();
    this.updateDisplay();
    this.ui.requestRender();
  }

  setArgsComplete(): void {
    this.argsComplete = true;
    this.updateDisplay();
    this.ui.requestRender();
  }

  updateResult(
    result: {
      content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
      details?: unknown;
      isError: boolean;
    },
    isPartial = false,
  ): void {
    this.result = result;
    this.isPartial = isPartial;
    if (!isPartial) toolActivity.end(this.toolCallId);
    this.updateDisplay();
    this.maybeConvertImagesForKitty();
  }

  private maybeConvertImagesForKitty(): void {
    const caps = getCapabilities();
    if (caps.images !== "kitty") return;
    if (!this.result) return;

    const imageBlocks = this.result.content.filter((c) => c.type === "image");
    const inlineImages = this.inlineImageIndexes(imageBlocks);
    for (let i = 0; i < imageBlocks.length; i++) {
      const img = imageBlocks[i];
      if (img === undefined) continue;
      if (!inlineImages.has(i)) continue;
      if (!img.data || !img.mimeType) continue;
      if (img.mimeType === "image/png") continue;
      if (this.convertedImages.has(i)) continue;
      if (this.convertingImageIndexes.has(i)) continue;
      if (this.failedImageIndexes.has(i)) continue;

      const index = i;
      this.convertingImageIndexes.add(index);
      convertToPng(img.data, img.mimeType)
        .then((converted) => {
          this.convertingImageIndexes.delete(index);
          if (converted) {
            this.convertedImages.set(index, converted);
          } else {
            this.failedImageIndexes.add(index);
          }
          this.updateDisplay();
          this.ui.requestRender();
          return converted !== null;
        })
        .catch(() => {
          this.convertingImageIndexes.delete(index);
          this.failedImageIndexes.add(index);
          this.updateDisplay();
          this.ui.requestRender();
          return false;
        });
    }
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    this.updateDisplay();
  }

  toggleTranscriptExpansion(): void {
    this.setExpanded(!this.expanded);
    this.ui.requestRender();
  }

  setShowImages(show: boolean): void {
    this.showImages = show;
    this.updateDisplay();
  }

  setImageWidthCells(width: number): void {
    this.imageWidthCells = Math.max(1, Math.floor(width));
    this.updateDisplay();
  }

  override invalidate(): void {
    super.invalidate();
    this.updateDisplay();
  }

  override render(width: number): string[] {
    const innerWidth = Math.max(1, Math.floor(width) - 4);
    const lines = [...this.selfRenderContainer.render(innerWidth)];
    if (this.result === undefined && (this.toolName === "read" || this.toolName === "write")) {
      const first = lines[0];
      const plainFirst = first === undefined ? "" : stripAnsi(first).trimStart();
      if (
        plainFirst.startsWith(this.toolName) ||
        (this.toolName === "read" && plainFirst.startsWith("[skill]"))
      ) {
        lines.shift();
      }
    }
    for (let i = 0; i < this.imageComponents.length; i++) {
      const spacer = this.imageSpacers[i];
      if (spacer) lines.push(...spacer.render(innerWidth));
      const imageComponent = this.imageComponents[i];
      if (imageComponent) lines.push(...imageComponent.render(innerWidth));
    }
    while (lines[0] === "") lines.shift();
    while (lines.at(-1) === "") lines.pop();
    for (let index = lines.length - 1; index > 0; index -= 1) {
      if (lines[index] === "" && lines[index - 1] === "") lines.splice(index, 1);
    }
    const status =
      this.result === undefined || this.isPartial
        ? "running"
        : this.result.isError
          ? "error"
          : "done";
    const target = this.cardSpec.target(this.args);
    const hint = this.shouldShowExpandHint(lines)
      ? this.expanded
        ? "click to collapse"
        : "click to expand"
      : undefined;
    return renderToolCardFrame(this.toolName, target, status, lines, width, bindTheme(theme), {
      color: this.cardSpec.color,
      durationMs: readToolCardDuration(this.rendererState),
      ...(this.result === undefined
        ? {}
        : {
            summary: this.cardResultSummary(theme),
          }),
      ...(hint === undefined ? {} : { hint }),
    });
  }

  private updateDisplay(): void {
    const renderContainer = this.selfRenderContainer;
    renderContainer.clear();
    if (this.executionStarted && (this.result === undefined || this.isPartial)) {
      stampToolCardStart(this.rendererState);
    }

    if (this.result === undefined) {
      if (this.genericCardRenderers !== undefined) {
        const component = this.genericCardRenderers.renderCall(
          this.args,
          theme,
          this.getRenderContext(this.callRendererComponent),
        );
        this.callRendererComponent = component;
        renderContainer.addChild(component);
      } else {
        const callRenderer = this.getCallRenderer();
        try {
          const component = callRenderer
            ? callRenderer(this.args, theme, this.getRenderContext(this.callRendererComponent))
            : this.createCallFallback();
          this.callRendererComponent = component;
          renderContainer.addChild(component);
        } catch {
          this.callRendererComponent = undefined;
          renderContainer.addChild(this.createCallFallback());
        }
      }
    } else if (this.genericCardRenderers !== undefined) {
      const component = this.genericCardRenderers.renderResult(
        {
          content: this.result.content as unknown as AgentToolResult<unknown>["content"],
          details: this.result.details,
        },
        { expanded: this.expanded, isPartial: this.isPartial },
        theme,
        this.getRenderContext(this.resultRendererComponent),
      );
      this.resultRendererComponent = component;
      renderContainer.addChild(component);
    } else {
      const resultRenderer = this.getResultRenderer();
      try {
        const component = resultRenderer
          ? resultRenderer(
              {
                content: this.result.content as unknown as AgentToolResult<unknown>["content"],
                details: this.result.details,
              },
              { expanded: this.expanded, isPartial: this.isPartial },
              theme,
              this.getRenderContext(this.resultRendererComponent),
            )
          : this.createResultFallback();
        if (component) {
          this.resultRendererComponent = component;
          renderContainer.addChild(component);
        }
      } catch {
        this.resultRendererComponent = undefined;
        const component = this.createResultFallback();
        if (component) renderContainer.addChild(component);
      }
    }

    for (const img of this.imageComponents) {
      this.removeChild(img);
    }
    this.imageComponents = [];
    for (const spacer of this.imageSpacers) {
      this.removeChild(spacer);
    }
    this.imageSpacers = [];

    if (this.result) {
      const imageBlocks = this.result.content.filter((c) => c.type === "image");
      const caps = getCapabilities();
      const inlineImages = this.inlineImageIndexes(imageBlocks);
      for (let i = 0; i < imageBlocks.length; i++) {
        const img = imageBlocks[i];
        if (img === undefined) continue;
        if (this.showImages && img.data && img.mimeType) {
          const converted = this.convertedImages.get(i);
          const imageData = converted?.data ?? img.data;
          const imageMimeType = converted?.mimeType ?? img.mimeType;
          const conversionFailed = this.failedImageIndexes.has(i);
          if (
            caps.images === "kitty" &&
            imageMimeType !== "image/png" &&
            inlineImages.has(i) &&
            !conversionFailed
          )
            continue;

          const spacer = new Spacer(1);
          this.addChild(spacer);
          this.imageSpacers.push(spacer);
          const imageComponent = new Image(
            inlineImages.has(i) ? imageData : "",
            imageMimeType,
            { fallbackColor: (s: string) => theme.fg("toolOutput", s) },
            {
              maxWidthCells: this.imageWidthCells,
              forceFallback: !inlineImages.has(i) || conversionFailed,
            },
            getImageDimensions(img.data, img.mimeType) ?? undefined,
          );
          this.imageComponents.push(imageComponent);
          this.addChild(imageComponent);
        }
      }
    }
  }

  private shouldShowExpandHint(body: readonly string[]): boolean {
    if (body.length > 1) return true;
    if (this.toolName === "read" && ("offset" in this.args || "limit" in this.args)) return true;
    if (this.result !== undefined) {
      if (this.result.isError) return true;
      if (this.result.content.some((block) => block.type === "text" && block.text?.trim() !== "")) {
        return true;
      }
    }
    return Object.entries(this.args).some(([key, value]) => {
      if (Array.isArray(value)) return value.length > 0;
      return (
        (key === "content" || key === "patch" || key === "oldText" || key === "newText") &&
        typeof value === "string" &&
        (value.includes("\n") || value.length > 80)
      );
    });
  }

  private resultDiff(): string | undefined {
    if (typeof this.result?.details !== "object" || this.result.details === null) return undefined;
    const diff = (this.result.details as Record<string, unknown>)["diff"];
    return typeof diff === "string" ? diff : undefined;
  }

  private cardResultText(): string {
    const result = this.result;
    if (result === undefined) return "";
    const cached = this.cachedCardResultText;
    if (cached?.result === result) return cached.text;
    const text = result.content
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join("\n");
    this.cachedCardResultText = { result, text };
    return text;
  }

  private cardResultSummary(rawTheme: typeof theme): string {
    const result = this.result;
    if (result === undefined) return "";
    const cached = this.cachedCardSummary;
    if (cached?.result === result) return cached.summary;
    const summary = this.cardSpec.summarize(
      {
        text: this.cardResultText(),
        diff: this.resultDiff(),
        details: result.details,
        isError: result.isError,
      },
      bindTheme(rawTheme),
    );
    this.cachedCardSummary = { result, summary };
    return summary;
  }

  private getTextOutput(): string {
    return getRenderedTextOutput(this.result, this.showImages, !this.showImages);
  }

  private inlineImageIndexes(imageBlocks: Array<{ data?: string }>): Set<number> {
    const inline = new Set<number>();
    let remaining = this.imageMemoryBudgetBytes;
    for (let index = imageBlocks.length - 1; index >= 0; index -= 1) {
      const data = imageBlocks[index]?.data;
      if (!data) continue;
      const bytes = Math.floor((data.length * 3) / 4);
      if (bytes > remaining) continue;
      inline.add(index);
      remaining -= bytes;
    }
    return inline;
  }
}
