/**
 * jardopi-playbook — playbook injection (microagents, T-224).
 *
 * Small STATIC task-specific snippets injected into context ONLY when a
 * deterministic trigger fires — e.g. a tool action touches a `Dockerfile`, so a
 * terse "Docker gotchas" playbook is appended to that tool's result. Pure
 * keyword/path match, zero embedding, zero LLM anywhere. FAIL-CLOSED: no trigger
 * match (and the opt-in toggle off) injects nothing. Each playbook is injected
 * AT MOST ONCE per session.
 *
 * The injection seam is a `tool_result` append (the same proven, non-disruptive
 * mechanism jardopi-drift uses for its detour nudge): when a tool's result comes
 * back, any not-yet-injected playbook whose trigger matches the tool's input is
 * appended as an extra text block, right where the model has just seen the
 * matching file/command.
 *
 * L1: imports only jardopi-core. L2: registers NO model-facing tool — it is a
 * hook, and the opt-in is a profile setting, not a new command. L3: the corpus
 * loads from ~/.pi (never the repo) and the once-per-session dedupe is in-memory
 * per process. L6: no provider requests, so no client identity is ever emitted.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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

/** The tool-result content blocks we return — literal `type` so the patch is
 *  assignable to Pi's `(TextContent | ImageContent)[]`. Non-text blocks pass through. */
type ResultBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/** The slice of ExtensionContext the extension reads. */
interface PlaybookCtx {
  cwd: string;
}

/** Injection seams so the extension is driven deterministically in tests. */
export interface PlaybookDeps {
  readConfig?: (cwd: string) => PlaybookConfig;
  /** The corpus (seed + user playbooks); defaults to the on-disk loader. */
  loadPlaybooks?: () => readonly Playbook[];
}

/**
 * Wire playbook injection onto `pi`. The config reader and the corpus loader are
 * both injectable; the defaults are the real implementations. The corpus is
 * loaded and compiled ONCE at registration (playbooks are static content, not
 * live state), and the once-per-session dedupe set lives for the process.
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
    if (!readConfig(playbookCtx.cwd).enabled) return undefined;

    const matches = matchInput(compiled, typed.input ?? {}).filter((pb) => !injected.has(pb.id));
    if (matches.length === 0) return undefined; // no trigger fired — inject nothing

    // Only ever APPEND to an existing block array. If the result content is some
    // other shape, leave it untouched — substituting would drop the real output.
    if (!Array.isArray(typed.content)) return undefined;
    const blocks = typed.content as ResultBlock[];
    const additions: ResultBlock[] = [];
    for (const pb of matches) {
      injected.add(pb.id); // at most once per session
      additions.push({ type: "text", text: renderPlaybook(pb) });
    }
    return { content: [...blocks, ...additions] };
  });
}

export default function (pi: ExtensionAPI): void {
  registerPlaybook(pi);
}
