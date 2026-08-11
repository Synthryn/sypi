import {
  Box,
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
  toolCardRenderers,
  type ToolCardRenderers,
} from "../../../core/tui/tool-card.ts";
import { convertToPng } from "../../../utils/image-convert.ts";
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
  const fields: string[] = [];
  for (const key of GENERIC_TARGET_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      fields.push(value.replace(/\s+/gu, " ").trim());
    } else if (typeof value === "number" || typeof value === "boolean") {
      fields.push(String(value));
    }
  }
  if (fields.length > 0) return fields.join(" · ");

  const fallback = Object.entries(record)
    .slice(0, 3)
    .map(([key, value]) => {
      if (typeof value === "string") return `${key}=${value.replace(/\s+/gu, " ").trim()}`;
      if (typeof value === "number" || typeof value === "boolean") {
        return `${key}=${String(value)}`;
      }
      return key;
    })
    .filter((value) => value !== "");
  return fallback.join(" · ");
}

export class ToolExecutionComponent extends Container {
  private contentBox: Box;
  private contentText: Text;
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
  private ui: TUI;
  private cwd: string;
  private executionStarted = false;
  private argsComplete = false;
  private result?: {
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    isError: boolean;
    details?: unknown;
  };
  private convertedImages: Map<number, { data: string; mimeType: string }> = new Map();
  private convertingImageIndexes = new Set<number>();
  private failedImageIndexes = new Set<number>();
  private hideComponent = false;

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
    this.showImages = options.showImages ?? true;
    this.imageWidthCells = options.imageWidthCells ?? 60;
    this.imageMemoryBudgetBytes = Math.max(
      0,
      Math.floor(options.imageMemoryBudgetBytes ?? MAX_INLINE_IMAGE_BYTES),
    );
    this.ui = ui;
    this.cwd = cwd;

    this.addChild(new Spacer(1));

    // Always create all shell variants. contentBox is used for default renderer-based composition.
    // selfRenderContainer is used when the tool renders its own framing.
    // contentText is reserved for generic fallback rendering when no tool definition exists.
    this.contentBox = new Box(1, 1, (text: string) => theme.bg("toolPendingBg", text));
    this.contentText = new Text("", 1, 1, (text: string) => theme.bg("toolPendingBg", text));
    this.selfRenderContainer = new Container();

    if (this.genericCardRenderers !== undefined) {
      this.addChild(this.selfRenderContainer);
    } else if (this.hasRendererDefinition()) {
      this.addChild(this.getRenderShell() === "self" ? this.selfRenderContainer : this.contentBox);
    } else {
      this.addChild(this.contentText);
    }

    this.updateDisplay();
  }

  // An extension's renderer wins over the built-in one for the same tool.
  private getCallRenderer(): AnyErasedToolDefinition["renderCall"] | undefined {
    return this.toolDefinition?.renderCall ?? this.builtInToolDefinition?.renderCall;
  }

  private getResultRenderer(): AnyErasedToolDefinition["renderResult"] | undefined {
    return this.toolDefinition?.renderResult ?? this.builtInToolDefinition?.renderResult;
  }

  private hasRendererDefinition(): boolean {
    return this.builtInToolDefinition !== undefined || this.toolDefinition !== undefined;
  }

  private getRenderShell(): "default" | "self" {
    return this.toolDefinition?.renderShell ?? this.builtInToolDefinition?.renderShell ?? "default";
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
    return new Text(theme.fg("toolTitle", theme.bold(this.toolName)), 0, 0);
  }

  private createResultFallback(): Component | undefined {
    const output = this.getTextOutput();
    if (!output) {
      return undefined;
    }
    return new Text(theme.fg("toolOutput", output), 0, 0);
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
    if (this.hideComponent) {
      return [];
    }

    if (
      this.genericCardRenderers !== undefined ||
      (this.hasRendererDefinition() && this.getRenderShell() === "self")
    ) {
      const contentLines = this.selfRenderContainer.render(width);
      if (contentLines.length === 0 && this.imageComponents.length === 0) {
        return [];
      }

      const lines: string[] = [];
      if (contentLines.length > 0) {
        lines.push("");
        lines.push(...contentLines);
      }
      for (let i = 0; i < this.imageComponents.length; i++) {
        const spacer = this.imageSpacers[i];
        if (spacer) {
          lines.push(...spacer.render(width));
        }
        const imageComponent = this.imageComponents[i];
        if (imageComponent) {
          lines.push(...imageComponent.render(width));
        }
      }
      return lines;
    }

    return super.render(width);
  }

  private updateDisplay(): void {
    const bgFn = this.isPartial
      ? (text: string) => theme.bg("toolPendingBg", text)
      : this.result?.isError
        ? (text: string) => theme.bg("toolErrorBg", text)
        : (text: string) => theme.bg("toolSuccessBg", text);

    let hasContent = false;
    this.hideComponent = false;
    if (this.genericCardRenderers !== undefined) {
      const renderContainer = this.selfRenderContainer;
      renderContainer.clear();
      const callRenderer = this.genericCardRenderers.renderCall;
      const callComponent = callRenderer(
        this.args,
        theme,
        this.getRenderContext(this.callRendererComponent),
      );
      this.callRendererComponent = callComponent;
      renderContainer.addChild(callComponent);
      hasContent = true;

      if (this.result) {
        const resultComponent = this.genericCardRenderers.renderResult(
          {
            content: this.result.content as unknown as AgentToolResult<unknown>["content"],
            details: this.result.details,
          },
          { expanded: this.expanded, isPartial: this.isPartial },
          theme,
          this.getRenderContext(this.resultRendererComponent),
        );
        this.resultRendererComponent = resultComponent;
        renderContainer.addChild(resultComponent);
        hasContent = true;
      }
    } else if (this.hasRendererDefinition()) {
      const renderContainer =
        this.getRenderShell() === "self" ? this.selfRenderContainer : this.contentBox;
      if (renderContainer instanceof Box) {
        renderContainer.setBgFn(bgFn);
      }
      renderContainer.clear();

      const callRenderer = this.getCallRenderer();
      if (!callRenderer) {
        renderContainer.addChild(this.createCallFallback());
        hasContent = true;
      } else {
        try {
          const component = callRenderer(
            this.args,
            theme,
            this.getRenderContext(this.callRendererComponent),
          );
          this.callRendererComponent = component;
          renderContainer.addChild(component);
          hasContent = true;
        } catch {
          this.callRendererComponent = undefined;
          renderContainer.addChild(this.createCallFallback());
          hasContent = true;
        }
      }

      if (this.result) {
        const resultRenderer = this.getResultRenderer();
        if (!resultRenderer) {
          const component = this.createResultFallback();
          if (component) {
            renderContainer.addChild(component);
            hasContent = true;
          }
        } else {
          try {
            const component = resultRenderer(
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
            hasContent = true;
          } catch {
            this.resultRendererComponent = undefined;
            const component = this.createResultFallback();
            if (component) {
              renderContainer.addChild(component);
              hasContent = true;
            }
          }
        }
      }
    } else {
      this.contentText.setCustomBgFn(bgFn);
      this.contentText.setText(this.formatToolExecution());
      hasContent = true;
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

    if (this.hasRendererDefinition() && !hasContent && this.imageComponents.length === 0) {
      this.hideComponent = true;
    }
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

  private formatToolExecution(): string {
    let text = theme.fg("toolTitle", theme.bold(this.toolName));
    const content = JSON.stringify(this.args, null, 2);
    if (content) {
      text += `\n\n${content}`;
    }
    const output = this.getTextOutput();
    if (output) {
      text += `\n${output}`;
    }
    return text;
  }
}
