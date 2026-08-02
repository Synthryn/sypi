/**
 * Stable runtime boundary for subagent adapters.
 *
 * The package owns lifetime accounting and cancellation. Hosts provide their
 * trusted profile/path policy and their presentation primitives, keeping an
 * adapter from reaching across several private core modules just to start a
 * child session.
 */
import {
  createAbortRoot,
  type AbortReceipt,
  type AbortRootOptions,
  type AbortScope,
  type Disposer,
} from "./abort.ts";

/** A host-defined resolved profile. The facade deliberately does not inspect it. */
export interface SubagentRuntimeProfile {
  readonly name: string;
}

/** A cancellable child or host resource. */
export interface SubagentRuntimeChild {
  readonly cancel: Disposer;
}

/** The host UI capabilities an adapter needs, kept generic to preserve its concrete contracts. */
export interface SubagentRuntimeSurface<TBoard, TForm, TToolCard, TRender> {
  readonly board: TBoard;
  readonly form: TForm;
  readonly toolCard: TToolCard;
  readonly render: TRender;
}

/** Dependencies supplied by a host adapter at its one explicit boundary. */
export interface SubagentRuntimeOptions<
  TProfile extends SubagentRuntimeProfile,
  TBoard,
  TForm,
  TToolCard,
  TRender,
> {
  /** Resolve only through the host's trust-aware profile policy. */
  readonly resolveProfile: (cwd: string, projectTrusted: boolean) => TProfile;
  /** Obtain a project-state location through the host's canonical path policy. */
  readonly projectPath: (domain: string, cwd: string) => string;
  /** Rendering and interaction seams remain host-owned, but typed and grouped. */
  readonly surface: SubagentRuntimeSurface<TBoard, TForm, TToolCard, TRender>;
  readonly abort?: AbortRootOptions;
}

/** One named session generation. A generation owns every registered child. */
export interface SubagentRuntimeSession {
  readonly generation: number;
  readonly signal: AbortSignal;
  track(name: string, child: SubagentRuntimeChild): () => void;
  cancel(): Promise<AbortReceipt>;
}

class RuntimeSession implements SubagentRuntimeSession {
  readonly generation: number;
  private readonly root: AbortScope;

  constructor(generation: number, root: AbortScope) {
    this.generation = generation;
    this.root = root;
  }

  get signal(): AbortSignal {
    return this.root.signal;
  }

  track(name: string, child: SubagentRuntimeChild): () => void {
    return this.root.child("subagent", name).onCancel(child.cancel);
  }

  cancel(): Promise<AbortReceipt> {
    return this.root.abort();
  }
}

/**
 * Package-owned coordinator for an adapter's current subagent generation.
 * Starting a replacement generation always cancels the prior one first, so a
 * reload cannot strand children owned by a stale extension instance.
 */
export class SubagentRuntime<
  TProfile extends SubagentRuntimeProfile,
  TBoard,
  TForm,
  TToolCard,
  TRender,
> {
  readonly surface: SubagentRuntimeSurface<TBoard, TForm, TToolCard, TRender>;
  private readonly resolve: (cwd: string, projectTrusted: boolean) => TProfile;
  private readonly pathFor: (domain: string, cwd: string) => string;
  private readonly abort: AbortRootOptions;
  private current: RuntimeSession | undefined;
  private generation = 0;

  constructor(options: SubagentRuntimeOptions<TProfile, TBoard, TForm, TToolCard, TRender>) {
    this.resolve = options.resolveProfile;
    this.pathFor = options.projectPath;
    this.surface = options.surface;
    this.abort = options.abort ?? {};
  }

  profile(cwd: string, projectTrusted: boolean): TProfile {
    return this.resolve(cwd, projectTrusted);
  }

  projectPath(domain: string, cwd: string): string {
    return this.pathFor(domain, cwd);
  }

  /** Start an initial generation; a second call is a reload and drains the prior one. */
  async start(label: string): Promise<SubagentRuntimeSession> {
    await this.current?.cancel();
    const session = new RuntimeSession(
      (this.generation += 1),
      createAbortRoot(`subagents:${label}`, this.abort),
    );
    this.current = session;
    return session;
  }

  /** Cancel the current generation. Safe when no session has started. */
  async shutdown(): Promise<AbortReceipt | undefined> {
    const session = this.current;
    this.current = undefined;
    return session?.cancel();
  }
}

/** Create the public subagent adapter boundary. */
export function createSubagentRuntime<
  TProfile extends SubagentRuntimeProfile,
  TBoard,
  TForm,
  TToolCard,
  TRender,
>(
  options: SubagentRuntimeOptions<TProfile, TBoard, TForm, TToolCard, TRender>,
): SubagentRuntime<TProfile, TBoard, TForm, TToolCard, TRender> {
  return new SubagentRuntime(options);
}
