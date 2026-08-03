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

/** A trusted roster read supplied by the host. The package never inspects it. */
export interface SubagentAdapterRoster {}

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

/**
 * One explicit host boundary for a subagent extension. Profile, roster and
 * paths remain host policy; boards, forms and rendering remain host UI seams.
 */
export interface SubagentAdapterHostOptions<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
  TToolCard,
  TRender,
> extends SubagentRuntimeOptions<TProfile, TBoard, TForm, TToolCard, TRender> {
  /** Resolve the effective roster through the host's trust-aware policy. */
  readonly resolveRoster: (cwd: string, projectTrusted: boolean) => TRoster;
}

/**
 * Stable host policy captured once at extension registration.  The package
 * owns construction of each runtime generation; the embedding host supplies
 * only its trust-aware reads and concrete UI capabilities.
 */
export interface SubagentAdapterBindingOptions<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
> {
  readonly resolveProfile: (cwd: string, projectTrusted: boolean) => TProfile;
  readonly resolveRoster: (cwd: string, projectTrusted: boolean) => TRoster;
  readonly projectPath: (domain: string, cwd: string) => string;
  readonly board: TBoard;
  readonly form: TForm;
  readonly abort?: AbortRootOptions;
}

/**
 * A registration is an application-owned pointer to one subagent runtime.
 * It is deliberately instance scoped: embedding two applications must never
 * make their children, reloads, or UI capabilities visible to one another.
 */
export interface SubagentAdapterRegistrationOptions<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
  TToolCard,
  TRender,
> extends SubagentAdapterBindingOptions<TProfile, TRoster, TBoard, TForm> {
  readonly toolCard: TToolCard;
  readonly render: TRender;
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
export class SubagentAdapterHost<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
  TToolCard,
  TRender,
> {
  readonly surface: SubagentRuntimeSurface<TBoard, TForm, TToolCard, TRender>;
  private readonly resolve: (cwd: string, projectTrusted: boolean) => TProfile;
  private readonly rosterFor: (cwd: string, projectTrusted: boolean) => TRoster;
  private readonly pathFor: (domain: string, cwd: string) => string;
  private readonly abort: AbortRootOptions;
  private current: RuntimeSession | undefined;
  private generation = 0;

  constructor(
    options: SubagentAdapterHostOptions<TProfile, TRoster, TBoard, TForm, TToolCard, TRender>,
  ) {
    this.resolve = options.resolveProfile;
    this.rosterFor = options.resolveRoster;
    this.pathFor = options.projectPath;
    this.surface = options.surface;
    this.abort = options.abort ?? {};
  }

  profile(cwd: string, projectTrusted: boolean): TProfile {
    return this.resolve(cwd, projectTrusted);
  }

  roster(cwd: string, projectTrusted: boolean): TRoster {
    return this.rosterFor(cwd, projectTrusted);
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

/** A typed, package-owned factory for one extension adapter's runtime hosts. */
export class SubagentAdapterBinding<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
> {
  private readonly options: SubagentAdapterBindingOptions<TProfile, TRoster, TBoard, TForm>;

  constructor(options: SubagentAdapterBindingOptions<TProfile, TRoster, TBoard, TForm>) {
    this.options = options;
  }

  create<TToolCard, TRender>(
    toolCard: TToolCard,
    render: TRender,
  ): SubagentAdapterHost<TProfile, TRoster, TBoard, TForm, TToolCard, TRender> {
    const abort = this.options.abort;
    return createSubagentAdapterHost({
      resolveProfile: this.options.resolveProfile,
      resolveRoster: this.options.resolveRoster,
      projectPath: this.options.projectPath,
      surface: { board: this.options.board, form: this.options.form, toolCard, render },
      ...(abort === undefined ? {} : { abort }),
    });
  }
}

/**
 * Core-owned registration lifecycle for the default subagent runtime. The
 * extension adapter may call this at registration time, but does not own a
 * process-global host or a second cancellation coordinator.
 */
export class SubagentAdapterRegistration<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
  TToolCard,
  TRender,
> {
  private readonly binding: SubagentAdapterBinding<TProfile, TRoster, TBoard, TForm>;
  private readonly toolCard: TToolCard;
  private readonly render: TRender;
  private host:
    | SubagentAdapterHost<TProfile, TRoster, TBoard, TForm, TToolCard, TRender>
    | undefined;

  constructor(
    options: SubagentAdapterRegistrationOptions<
      TProfile,
      TRoster,
      TBoard,
      TForm,
      TToolCard,
      TRender
    >,
  ) {
    const { toolCard, render, ...binding } = options;
    this.binding = createSubagentAdapterBinding(binding);
    this.toolCard = toolCard;
    this.render = render;
  }

  /** Register once and return the same runtime pointer on subsequent calls. */
  register(): SubagentAdapterHost<TProfile, TRoster, TBoard, TForm, TToolCard, TRender> {
    this.host ??= this.binding.create(this.toolCard, this.render);
    return this.host;
  }

  /** The current runtime pointer, undefined until this application registers it. */
  pointer(): SubagentAdapterHost<TProfile, TRoster, TBoard, TForm, TToolCard, TRender> | undefined {
    return this.host;
  }

  /** Stop this application's runtime; later registration creates a fresh host. */
  async unregister(): Promise<AbortReceipt | undefined> {
    const host = this.host;
    this.host = undefined;
    return host?.shutdown();
  }
}

/** Historical name for hosts that have no roster read seam. */
export type SubagentRuntime<
  TProfile extends SubagentRuntimeProfile,
  TBoard,
  TForm,
  TToolCard,
  TRender,
> = SubagentAdapterHost<TProfile, SubagentAdapterRoster, TBoard, TForm, TToolCard, TRender>;

/** Create the package-owned trusted subagent adapter host. */
export function createSubagentAdapterHost<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
  TToolCard,
  TRender,
>(
  options: SubagentAdapterHostOptions<TProfile, TRoster, TBoard, TForm, TToolCard, TRender>,
): SubagentAdapterHost<TProfile, TRoster, TBoard, TForm, TToolCard, TRender> {
  return new SubagentAdapterHost(options);
}

/** Capture one adapter's typed host policy at registration time. */
export function createSubagentAdapterBinding<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
>(
  options: SubagentAdapterBindingOptions<TProfile, TRoster, TBoard, TForm>,
): SubagentAdapterBinding<TProfile, TRoster, TBoard, TForm> {
  return new SubagentAdapterBinding(options);
}

/** Create a scoped default-runtime registration without an extension global. */
export function createSubagentAdapterRegistration<
  TProfile extends SubagentRuntimeProfile,
  TRoster extends SubagentAdapterRoster,
  TBoard,
  TForm,
  TToolCard,
  TRender,
>(
  options: SubagentAdapterRegistrationOptions<TProfile, TRoster, TBoard, TForm, TToolCard, TRender>,
): SubagentAdapterRegistration<TProfile, TRoster, TBoard, TForm, TToolCard, TRender> {
  return new SubagentAdapterRegistration(options);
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
  return createSubagentAdapterHost({
    ...options,
    resolveRoster: (): SubagentAdapterRoster => ({}),
  });
}
