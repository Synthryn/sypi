export type RunStatus = "running" | "needs-approval" | "done" | "failed" | "canceled" | "idle";

export interface RunRecord {
  readonly id: string;
  readonly name: string;
  readonly task: string;
  readonly status: RunStatus;
  readonly statusLabel: string;
  readonly model: string;
  readonly elapsed: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly summary: string;
  readonly unread: number;
  readonly toolCalls: number;
  readonly worktree: string;
  readonly ticket: string;
  readonly result: string;
  readonly tail: readonly string[];
  readonly isolated: boolean;
  readonly displayOrder: number;
}

export interface RunsModel {
  readonly enabled: boolean;
  readonly reason: string;
  readonly availableAgents: readonly string[];
  readonly records: readonly RunRecord[];
  readonly total: number;
  readonly active: number;
  readonly attention: number;
}

export interface RunsViewOptions {
  readonly document?: Document;
  readonly toast?: (message: string) => void;
}

export interface RunsContext {
  readonly root: Element;
  readonly snapshot?: unknown;
  readonly capabilities?: unknown;
  readonly state?: { snapshot?: unknown };
  readonly request?: (path: string, options?: Record<string, unknown>) => Promise<unknown>;
  readonly refresh?: (reason?: string) => Promise<void> | void;
  readonly toast?: (message: string) => void;
  readonly openAgent?: (agentId: string, run: RunRecord) => Promise<void> | void;
}

export function statusLabel(value: unknown): string;
export function formatElapsed(startedAt: unknown, now?: number, finishedAt?: unknown): string;
export function normalizeRunRecord(value: unknown, index?: number, now?: number): RunRecord;
export function normalizeRunsSnapshot(snapshot: unknown, now?: number): RunsModel;
export function renderRunsMarkup(
  model: RunsModel,
  options?: {
    readonly search?: string;
    readonly filter?: string;
    readonly expanded?: ReadonlySet<string>;
    readonly steering?: ReadonlySet<string>;
    readonly pending?: ReadonlySet<string>;
    readonly steerDrafts?: ReadonlyMap<string, string>;
  },
): string;
export function createRunsView(options?: RunsViewOptions): {
  readonly view: Element;
  readonly model: RunsModel;
  update(context: RunsContext): void;
  render(focusSelector?: string): void;
  destroy(): void;
};
export const MAX_RENDERED_RUNS: number;
export const modules: readonly {
  readonly id: string;
  readonly route: string;
  readonly capability: string;
}[];
