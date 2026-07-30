/**
 * sypi-playbook: playbook injection.
 *
 * Small static task-specific snippets injected into context only when a
 * deterministic trigger fires (e.g. a tool touches a Dockerfile) — pure
 * keyword/path match, zero embedding, zero LLM. Fail-closed: no trigger
 * match (or the opt-in toggle off) injects nothing, and each playbook is
 * injected at most once per session, appended to the tool_result content.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { type PlaybookConfig, readPlaybookConfig } from "./config.ts";
import { loadAllPlaybooks, type Playbook } from "./playbooks.ts";
import { type CompiledPlaybook, compilePlaybook, matchInput, renderPlaybook } from "./triggers.ts";

/** A tool_result event, narrowed to the fields this extension reads. */
interface ToolEvent {
  toolName: string;
  input?: Record<string, unknown>;
  content?: unknown;
  isError?: boolean;
}

/** The tool-result content blocks we return; literal `type` so the patch is
 *  assignable to Pi's `(TextContent | ImageContent)[]`. Non-text blocks pass through. */
type ResultBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/** The slice of ExtensionContext the extension reads. */
interface PlaybookCtx {
  cwd: string;
  isProjectTrusted(): boolean;
}

/** Injection seams so the extension is driven deterministically in tests. */
export interface PlaybookDeps {
  readConfig?: (cwd: string, projectTrusted?: boolean) => PlaybookConfig;
  /** The corpus (seed + user playbooks); defaults to the on-disk loader. */
  loadPlaybooks?: () => readonly Playbook[];
}

/**
 * The corpus is loaded and compiled ONCE at registration, since playbooks
 * are static content, not live state.
 */
export function registerPlaybook(pi: ExtensionAPI, deps: PlaybookDeps = {}): void {
  const readConfig = deps.readConfig ?? readPlaybookConfig;
  const load = deps.loadPlaybooks ?? loadAllPlaybooks;
  const compiled: readonly CompiledPlaybook[] = load().map(compilePlaybook);
  const injected = new Set<string>();

  pi.on("tool_result", async (event, ctx) => {
    const typed = event as unknown as ToolEvent;
    const playbookCtx = ctx as unknown as PlaybookCtx;

    // Opt-in gate first, cheapest and the fail-closed default: off injects nothing.
    if (!readConfig(playbookCtx.cwd, playbookCtx.isProjectTrusted()).enabled) return undefined;

    const matches = matchInput(compiled, typed.input ?? {}).filter((pb) => !injected.has(pb.id));
    if (matches.length === 0) return undefined;

    // Only ever APPEND to an existing block array. If the result content is some
    // other shape, leave it untouched; substituting would drop the real output.
    if (!Array.isArray(typed.content)) return undefined;
    const blocks = typed.content as ResultBlock[];
    const additions: ResultBlock[] = [];
    for (const pb of matches) {
      injected.add(pb.id);
      additions.push({ type: "text", text: renderPlaybook(pb) });
    }
    return { content: [...blocks, ...additions] };
  });
}

export default function (pi: ExtensionAPI): void {
  registerPlaybook(pi);
}
