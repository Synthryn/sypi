import {
  createInputInteractionArtifactSnapshot,
  createNodeTerminalApp,
  runNodeTerminalApp,
  TerminalAppError,
  type NodeTerminalApp,
  type NodeTerminalAppFactoryOptions,
  type TerminalAppRenderContext,
  type TerminalAppRenderOutput,
  type TerminalAppRunReceipt,
} from "@sytui/host-node";
import { renderElement, type AppSource, type UIElement, type SceneRenderOptions } from "@sytui/jsx";

const DEFAULT_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });

export interface SytuiRenderOptions {
  readonly defaultViewport?: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly sessionGeneration?: bigint;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: SceneRenderOptions["unicodeProfile"];
}

export interface SytuiAppOptions<State> extends Omit<
  NodeTerminalAppFactoryOptions<State, UIElement>,
  "renderRoot" | "source"
> {
  readonly source: AppSource<State>;
  readonly render?: SytuiRenderOptions;
}

export type SytuiApp<State> = NodeTerminalApp<State, UIElement>;

export type SytuiRenderRoot = (
  root: UIElement,
  context: TerminalAppRenderContext,
) => TerminalAppRenderOutput;

/**
 * Create the canonical renderer bridge for one terminal app instance.
 *
 * Each root is projected and rendered through `@sytui/jsx`; interaction
 * artifacts are adapted by the host package so this facade owns no duplicate
 * scene traversal or terminal encoding logic.
 */
export function createSytuiRenderRoot(options: SytuiRenderOptions = {}): SytuiRenderRoot {
  const defaultViewport = options.defaultViewport ?? DEFAULT_VIEWPORT;
  const sessionGeneration = options.sessionGeneration ?? 1n;
  let focusedNodeId: bigint | null = null;
  let revision = 0n;
  return (root, context) => {
    for (const event of context.events) {
      if (event.targetId !== null) focusedNodeId = event.targetId;
    }
    const nextRevision = revision + 1n;
    const viewport = context.interaction.viewport ?? defaultViewport;
    const rendered = renderElement(root, {
      baseRevision: revision === 0n ? null : revision,
      focusedNodeId,
      revision: nextRevision,
      sessionGeneration,
      themeProfileHash: options.themeProfileHash,
      unicodeProfile: options.unicodeProfile,
      viewport,
    });
    if (!rendered.ok) {
      throw new TerminalAppError(
        "SYTUI_APP_RENDER_FAILURE",
        "a UIElement tree that renders to a valid CellFrame",
        rendered.error.code,
        rendered.error.remedy,
      );
    }
    revision = nextRevision;
    return Object.freeze({
      artifacts: createInputInteractionArtifactSnapshot(rendered.value.result),
      frame: rendered.value.cellFrame,
    });
  };
}

/** Create a source-backed app using SyTUI's canonical Node host and renderer. */
export function createSytuiApp<State>(options: SytuiAppOptions<State>): SytuiApp<State> {
  const { render, source, ...hostOptions } = options;
  return createNodeTerminalApp({
    ...hostOptions,
    renderRoot: createSytuiRenderRoot(render),
    source,
  });
}

/** Run a source-backed app until the canonical host returns its receipt. */
export function runSytuiApp<State>(
  options: SytuiAppOptions<State>,
): Promise<TerminalAppRunReceipt> {
  const { render, source, ...hostOptions } = options;
  return runNodeTerminalApp({
    ...hostOptions,
    renderRoot: createSytuiRenderRoot(render),
    source,
  });
}

/** Familiar aliases for the default SyTUI application entry point. */
export const createApp = createSytuiApp;
export const runApp = runSytuiApp;

export type { AppSource, UIElement } from "@sytui/jsx";
export type {
  NodeTerminalAppFactoryOptions,
  TerminalAppRenderContext,
  TerminalAppRenderOutput,
  TerminalAppRunReceipt,
} from "@sytui/host-node";
