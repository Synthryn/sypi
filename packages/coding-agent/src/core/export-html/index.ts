import type { AgentState } from "@synthryn/sypi-agent-core";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { basename, join } from "path";
import { APP_NAME, getExportTemplateDir, isBunBinary } from "../../config.ts";
import { resolveExportSurfaceColors } from "../../modes/interactive/theme/export-colors.ts";
import { getResolvedThemeColors } from "../../modes/interactive/theme/theme.ts";
import { normalizePath, resolvePath } from "../../utils/paths.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import type { SessionEntry } from "../session-manager.ts";
import { SessionManager } from "../session-manager.ts";

/**
 * Interface for rendering custom tools to HTML.
 * Used by agent-session to pre-render extension tool output.
 */
export interface ToolHtmlRenderer {
  /** Render a tool call to HTML. Returns undefined if tool has no custom renderer. */
  renderCall(toolCallId: string, toolName: string, args: unknown): string | undefined;
  /** Render a tool result to HTML. Returns collapsed/expanded or undefined if tool has no custom renderer. */
  renderResult(
    toolCallId: string,
    toolName: string,
    result: Array<{ type: string; text?: string; data?: string; mimeType?: string }>,
    details: unknown,
    isError: boolean,
  ): { collapsed?: string; expanded?: string } | undefined;
}

/** Pre-rendered HTML for a custom tool call and result */
interface RenderedToolHtml {
  callHtml?: string;
  resultHtmlCollapsed?: string;
  resultHtmlExpanded?: string;
}

export interface ExportOptions {
  outputPath?: string;
  themeName?: string;
  /** Optional tool renderer for custom tools */
  toolRenderer?: ToolHtmlRenderer;
}

/**
 * Generate CSS custom property declarations from theme colors.
 */
function generateThemeVars(themeName?: string): string {
  const colors = getResolvedThemeColors(themeName);
  const lines: string[] = [];
  for (const [key, value] of Object.entries(colors)) {
    lines.push(`--${key}: ${value};`);
  }

  const surfaces = resolveExportSurfaceColors(themeName);
  lines.push(`--exportPageBg: ${surfaces.pageBg};`);
  lines.push(`--exportCardBg: ${surfaces.cardBg};`);
  lines.push(`--exportInfoBg: ${surfaces.infoBg};`);

  return lines.join("\n      ");
}

interface SessionData {
  header: ReturnType<SessionManager["getHeader"]>;
  entries: ReturnType<SessionManager["getEntries"]>;
  leafId: string | null;
  systemPrompt?: string;
  tools?: Array<Pick<ToolDefinition, "name" | "description" | "parameters">>;
  /** Pre-rendered HTML for custom tool calls/results, keyed by tool call ID */
  renderedTools?: Record<string, RenderedToolHtml>;
}

interface EmbeddedExportAsset {
  readonly name: string;
  text(): Promise<string>;
}

const EMBEDDED_EXPORT_ASSETS = {
  template: "export-html-template-html.asset",
  css: "export-html-template-css.asset",
  javascript: "export-html-template-js.asset",
  marked: "export-html-marked-min-js.asset",
  highlight: "export-html-highlight-min-js.asset",
} as const;

/**
 * A compiled binary must use its compile-time HTML assets. Falling back to a
 * neighboring directory would make a copied binary silently depend on files it
 * did not ship with.
 */
async function readExportAsset(
  asset: keyof typeof EMBEDDED_EXPORT_ASSETS,
  path: string,
): Promise<string> {
  if (!isBunBinary) return readFileSync(path, "utf-8");

  const candidate = (globalThis as { Bun?: unknown }).Bun;
  const files =
    candidate !== null && typeof candidate === "object"
      ? (candidate as { embeddedFiles?: unknown }).embeddedFiles
      : undefined;
  if (!Array.isArray(files)) {
    throw new Error("compiled binary is missing HTML export assets");
  }
  const stagedName = EMBEDDED_EXPORT_ASSETS[asset];
  const prefix = `${stagedName.slice(0, stagedName.lastIndexOf("."))}-`;
  const file = (files as readonly EmbeddedExportAsset[]).find((entry) =>
    entry.name.startsWith(prefix),
  );
  if (file === undefined) {
    throw new Error(
      `compiled binary is missing HTML export asset ${EMBEDDED_EXPORT_ASSETS[asset]}`,
    );
  }
  return file.text();
}

/**
 * Core HTML generation logic shared by both export functions.
 */
async function generateHtml(sessionData: SessionData, themeName?: string): Promise<string> {
  const templateDir = getExportTemplateDir();
  const [template, templateCss, templateJs, markedJs, hljsJs] = await Promise.all([
    readExportAsset("template", join(templateDir, "template.html")),
    readExportAsset("css", join(templateDir, "template.css")),
    readExportAsset("javascript", join(templateDir, "template.js")),
    readExportAsset("marked", join(templateDir, "vendor", "marked.min.js")),
    readExportAsset("highlight", join(templateDir, "vendor", "highlight.min.js")),
  ]);

  const themeVars = generateThemeVars(themeName);
  const { pageBg, cardBg, infoBg } = resolveExportSurfaceColors(themeName);

  // Base64 encode session data to avoid escaping issues
  const sessionDataBase64 = Buffer.from(JSON.stringify(sessionData)).toString("base64");

  // Build the CSS with theme variables injected
  const css = templateCss
    .replace("{{THEME_VARS}}", themeVars)
    .replace("{{BODY_BG}}", pageBg)
    .replace("{{CONTAINER_BG}}", cardBg)
    .replace("{{INFO_BG}}", infoBg);

  return template
    .replace("{{CSS}}", css)
    .replace("{{JS}}", templateJs)
    .replace("{{SESSION_DATA}}", sessionDataBase64)
    .replace("{{MARKED_JS}}", markedJs)
    .replace("{{HIGHLIGHT_JS}}", hljsJs);
}

/** Tools rendered directly by the HTML template (not pre-rendered via TUI→ANSI→HTML pipeline) */
const TEMPLATE_RENDERED_TOOLS = new Set(["bash", "read", "write", "edit", "ls"]);

/**
 * Pre-render custom tools to HTML using their TUI renderers.
 */
function preRenderCustomTools(
  entries: SessionEntry[],
  toolRenderer: ToolHtmlRenderer,
): Record<string, RenderedToolHtml> {
  const renderedTools: Record<string, RenderedToolHtml> = {};

  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const msg = entry.message;

    // Find tool calls in assistant messages
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === "toolCall" && !TEMPLATE_RENDERED_TOOLS.has(block.name)) {
          const callHtml = toolRenderer.renderCall(block.id, block.name, block.arguments);
          if (callHtml) {
            renderedTools[block.id] = { callHtml };
          }
        }
      }
    }

    // Find tool results
    if (msg.role === "toolResult" && msg.toolCallId) {
      const toolName = msg.toolName || "";
      // Only render if we have a pre-rendered call OR it's not template-rendered
      const existing = renderedTools[msg.toolCallId];
      if (existing || !TEMPLATE_RENDERED_TOOLS.has(toolName)) {
        const rendered = toolRenderer.renderResult(
          msg.toolCallId,
          toolName,
          msg.content,
          msg.details,
          msg.isError || false,
        );
        if (rendered) {
          renderedTools[msg.toolCallId] = {
            ...existing,
            ...(rendered.collapsed === undefined
              ? {}
              : { resultHtmlCollapsed: rendered.collapsed }),
            ...(rendered.expanded === undefined ? {} : { resultHtmlExpanded: rendered.expanded }),
          };
        }
      }
    }
  }

  return renderedTools;
}

/**
 * Export session to HTML using SessionManager and AgentState.
 * Used by TUI's /export command.
 */
export async function exportSessionToHtml(
  sm: SessionManager,
  state?: AgentState,
  options?: ExportOptions | string,
): Promise<string> {
  const opts: ExportOptions = typeof options === "string" ? { outputPath: options } : options || {};

  const sessionFile = sm.getSessionFile();
  if (!sessionFile) {
    throw new Error("Cannot export in-memory session to HTML");
  }
  if (!existsSync(sessionFile)) {
    throw new Error("Nothing to export yet - start a conversation first");
  }

  const entries = sm.getEntries();

  // Pre-render custom tools if a tool renderer is provided
  let renderedTools: Record<string, RenderedToolHtml> | undefined;
  if (opts.toolRenderer) {
    renderedTools = preRenderCustomTools(entries, opts.toolRenderer);
    // Only include if we actually rendered something
    if (Object.keys(renderedTools).length === 0) {
      renderedTools = undefined;
    }
  }
  const systemPrompt = state?.systemPrompt;
  const tools = state?.tools?.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));

  const sessionData: SessionData = {
    header: sm.getHeader(),
    entries,
    leafId: sm.getLeafId(),
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    ...(tools === undefined ? {} : { tools }),
    ...(renderedTools === undefined ? {} : { renderedTools }),
  };

  const html = await generateHtml(sessionData, opts.themeName);

  let outputPath = opts.outputPath ? normalizePath(opts.outputPath) : undefined;
  if (!outputPath) {
    const sessionBasename = basename(sessionFile, ".jsonl");
    outputPath = `${APP_NAME}-session-${sessionBasename}.html`;
  }

  writeFileSync(outputPath, html, "utf8");
  return outputPath;
}

/**
 * Export session file to HTML (standalone, without AgentState).
 * Used by CLI for exporting arbitrary session files.
 */
export async function exportFromFile(
  inputPath: string,
  options?: ExportOptions | string,
): Promise<string> {
  const opts: ExportOptions = typeof options === "string" ? { outputPath: options } : options || {};
  const resolvedInputPath = resolvePath(inputPath);

  if (!existsSync(resolvedInputPath)) {
    throw new Error(`File not found: ${resolvedInputPath}`);
  }

  const sm = SessionManager.open(resolvedInputPath);

  const sessionData: SessionData = {
    header: sm.getHeader(),
    entries: sm.getEntries(),
    leafId: sm.getLeafId(),
  };

  const html = await generateHtml(sessionData, opts.themeName);

  let outputPath = opts.outputPath ? normalizePath(opts.outputPath) : undefined;
  if (!outputPath) {
    const inputBasename = basename(resolvedInputPath, ".jsonl");
    outputPath = `${APP_NAME}-session-${inputBasename}.html`;
  }

  writeFileSync(outputPath, html, "utf8");
  return outputPath;
}
