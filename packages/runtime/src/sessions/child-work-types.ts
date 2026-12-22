import type {
  ChildCompaction,
  ChildModelRef,
  ChildRoleBinding,
  ChildWorkRef,
  ChildWorkSnapshot,
  HostChildWork,
} from "../../../protocol/src/child-work-contract.ts";
import type { ModelRole } from "../../../protocol/src/model-controls.ts";
import type { ToolTarget } from "../../../protocol/src/plugin-customization-contract.ts";
import type { ClientSubmitResult } from "./client-submit.ts";
import type { RuntimeFileExecutionOwner } from "./file-execution.ts";
import type { ChildWorkStore } from "../storage/child-work.ts";
import type { QueueJournal } from "../storage/journal.ts";
import { type ChildWorktree, type ChildWorktrees } from "./child-worktree.ts";
import type { ChildExecutionOutcome } from "./child-work.ts";
import type { ChildSettings } from "../service/application/child-work-policy.ts";

export type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
export interface Family {
  readonly parent: Admitted;
  readonly ref: ChildWorkRef;
  readonly config: HostChildWork;
  readonly tools: readonly ToolTarget[];
  readonly children: Map<string, ChildEntry>;
  readonly keys: Map<string, { fingerprint: string; entry: ChildEntry }>;
  accepting: boolean;
  stopping: boolean;
  revision: string;
  active: number;
  /** Models the parent's session approved for helpers when this run was admitted; later approvals never reach it. */
  readonly approved: readonly ChildModelRef[];
}
export interface ChildEntry {
  snapshot: ChildWorkSnapshot;
  readonly admitted: Admitted;
  readonly controller: AbortController;
  readonly done: {
    readonly promise: Promise<void>;
    resolve(): void;
    reject(reason: unknown): void;
  };
  /** Started with `background`: nobody awaits it, so its result is delivered to the session when it ends. */
  background?: boolean;
  /** Started with `detached`, or revived without `awaited`: it keeps running after the turn that started it, and its result is delivered to the session. */
  detached?: boolean;
  /** The service tier the spawn asked for; every attempt's requests carry it where the model takes one. */
  serviceTier?: string;
  /** The compaction the spawn asked for; every admission of this child (fallback, revive) carries it. */
  compaction?: ChildCompaction;
  /** Set for an isolated child; `state` ends at `applied` or `discarded`. */
  worktree?: {
    readonly tree: ChildWorktree;
    state: "active" | "applied" | "discarded";
    /** What an automatic apply merged, kept to report. */
    applied?: { readonly files: readonly string[]; readonly stat: string };
  };
  /** A model or effort chosen after admission; the next attempt runs on it (`used` once one has). */
  pending?: { readonly binding: ChildModelRef; readonly effort: string | null; used: boolean };
  /** The binding the child's latest attempt runs or ran on; absent before its first attempt. */
  current?: ChildRoleBinding;
  /** Bindings an attempt has started on; a retarget to one of them could never run. */
  readonly attempted: Set<string>;
}
/** The settlement of a child entry; a rejection nobody joins is not an unhandled one. */
export function childCompletion(): ChildEntry["done"] {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  // Nobody may join a detached child, and its last journal write can fail once the runtime closes.
  promise.catch(() => {});
  return { promise, resolve, reject };
}
export interface ChildCaller {
  readonly origin: string;
  readonly packageId: string;
  readonly contributionId: string;
}
export interface ChildWorkOwnerOptions {
  /** The file owner of the folder the parent runs in; its children are admitted and enforced there. */
  readonly ownerOf: (parent: Admitted) => Promise<RuntimeFileExecutionOwner>;
  /** The folder the parent runs in: its isolated children get worktrees of it. */
  readonly folderOf: (parent: Admitted) => string;
  readonly journal: QueueJournal & { readonly children: ChildWorkStore };
  readonly validateRole?: (role: ChildRoleBinding) => void;
  readonly execute: (
    admitted: Admitted,
    role: ChildRoleBinding,
    signal: AbortSignal,
    serviceTier?: string,
  ) => Promise<ChildExecutionOutcome>;
  readonly publish: (snapshot: ChildWorkSnapshot) => void;
  /** Hands a finished background child's result to its parent session; nobody awaits such a child. */
  readonly deliver?: (snapshot: ChildWorkSnapshot) => void;
  /** Puts a message in a live child's inbox as its next input; false when the mailbox refused it. */
  readonly post?: (sessionId: string, childRunId: string, text: string) => boolean;
  /** A person's message for a live child, under the person's own limits; true when delivered, else why not. */
  readonly postFromPerson?: (sessionId: string, childRunId: string, text: string) => true | string;
  /** A run's retained children are all gone: whatever the owner kept for them can go. */
  readonly release?: (parentRunId: string) => void;
  /** The user's live fallback chains; a role listed here uses them in place of the profile's. */
  readonly fallbacks?: () => HostChildWork["fallbacks"];
  /** The model of a role in the parent's own profile: child roles still on their suggested model use it. */
  readonly roleModel?: (parent: Admitted, role: ModelRole) => ChildModelRef | undefined;
  /** Where isolated children's git worktrees live; absent: isolation is refused. */
  readonly worktrees?: ChildWorktrees;
  /** The user's live bound on children running at once; overrides the profile's `active` limit. */
  readonly parallel?: () => number | undefined;
  /** The user's live child settings: isolation allowed, apply on finish, longest run. */
  readonly settings?: () => ChildSettings;
  /** Folders of agent role files, read when a run's children are bound: the parent's folder's own first. */
  readonly roleDirs?: (parent: Admitted) => readonly string[];
  /** The models the parent's profile itself reaches (its own and its roles'): a child may be moved to these. */
  readonly profileModels?: (parent: Admitted) => readonly ChildModelRef[];
  /** The models a person approved for helpers of this session, read once when a run is bound. */
  readonly approvedModels?: (sessionId: string) => readonly ChildModelRef[];
}
/** What the child-work operations need from their owner. */
export interface ChildWorkHost {
  readonly input: ChildWorkOwnerOptions;
  readonly childRuns: Set<string>;
  family(runId: string): Family;
  roles(runId: string, caller: ChildCaller): { readonly roles: readonly ChildRoleBinding[] };
  promote(family: Family): void;
  /** Runs `operation` after every earlier child-work operation, as a package's own call would. */
  serialize<T>(operation: () => Promise<T>): Promise<T>;
  stop(runId: string, keepDetached?: boolean): void;
  /** Detached children of every run that have not finished. */
  detachedRunning(): number;
  /** Every child this runtime still tracks: current runs and retained earlier turns of every session. */
  everyChild(): Iterable<ChildEntry>;
}
