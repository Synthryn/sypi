import type { AuthoritySnapshot } from "../../permissions/grants.ts";
import type { GrantEnforcement } from "../../service/grants.ts";
import { type OriginalStore } from "../../artifacts/originals.ts";
import { type Journal, type JournalScope } from "../../storage/journal.ts";
import { type HarCallResult } from "../har/execute.ts";
import type { HarArguments } from "../har/tool.ts";
import { type FileReadRange, type FileReadResult } from "../file-read.ts";
import { type WorkspaceSearchInput, type WorkspaceSearchResult } from "../workspace-search.ts";
import type { EnvFileGate } from "../env-files.ts";
import type { GlobInput, GlobResult } from "../glob.ts";
import type { SearchLine } from "../file-search.ts";
import type { AddressRuntime } from "../../addresses/runtime.ts";
import type { AddressRun } from "../../addresses/types.ts";
import type { PreparedCommand } from "../../addresses/command.ts";
import type { CommandToolCall } from "../../agent/file-tool-prepare.ts";

export interface ManagedFileExecution {
  readonly profileId: string;
  readonly runId: string;
  readonly generation: string;
  readonly configRevision: string;
}

export interface ManagedFileUserPolicy {
  readonly searchExcludes?: {
    readonly profile?: readonly string[];
    readonly workspace?: readonly string[];
  };
  readonly grants: readonly {
    readonly id: string;
    readonly directory: string;
    readonly operations: readonly ("read" | "edit" | "write")[];
  }[];
}

export interface ManagedFileApprovalRequest {
  readonly approvalBinding: string;
  readonly callId: string;
  readonly execution: ManagedFileExecution;
  readonly grantId: string;
  /** Configured grant that bounds a consent request; revoking it settles the approval. */
  readonly ceilingGrantId?: string;
  readonly path: string;
  readonly workspaceRoot: string;
  /** Set when the file is under a directory the session added to its workspace. */
  readonly addedRoot?: true;
  readonly resourcePath: string;
  readonly resourceIdentity: ManagedFileResourceIdentity;
  readonly journalScope: JournalScope;
  readonly expectedRevision: string;
  readonly replacement: string;
}

interface ManagedFileWriteApprovalBase {
  readonly approvalBinding: string;
  readonly callId: string;
  readonly execution: ManagedFileExecution;
  readonly grantId: string;
  readonly path: string;
  readonly workspaceRoot: string;
  /** Set when the file is under a directory the session added to its workspace. */
  readonly addedRoot?: true;
  readonly resourcePath: string;
  readonly parentIdentity: ManagedFileResourceIdentity;
  readonly journalScope: JournalScope;
  readonly replacement: string;
}

export type ManagedFileWriteApprovalRequest =
  | (ManagedFileWriteApprovalBase & {
      readonly operation: "create";
      readonly expectedRevision: null;
    })
  | (ManagedFileWriteApprovalBase & {
      readonly operation: "replace";
      readonly resourceIdentity: ManagedFileResourceIdentity;
      readonly expectedRevision: string;
    });

/** The part of a change the person kept after reviewing it hunk by hunk. */
export interface ManagedFileSelected {
  /** The whole file text to write instead of the model's replacement. */
  readonly replacement: string;
  /** What was applied and rejected, in words for the model. */
  readonly review: string;
}

export interface ManagedFileWriteApproval {
  readonly approvalId: string;
  readonly approvalBinding: string;
  readonly selected?: ManagedFileSelected;
}

export interface ManagedFileResourceIdentity {
  readonly device: string;
  readonly inode: string;
}

/** Retained by trusted runtime bootstrap; never expose this port to a model or plugin. */
export interface ManagedFileOwnerPort {
  requestRead?(
    request: ManagedFileApprovalRequest,
    signal?: AbortSignal,
  ): Promise<{ readonly approvalId: string } | undefined>;
  requestEdit(
    request: ManagedFileApprovalRequest,
  ): Promise<{ readonly approvalId: string; readonly selected?: ManagedFileSelected } | undefined>;
  requestWrite?(
    request: ManagedFileWriteApprovalRequest,
  ): Promise<ManagedFileWriteApproval | undefined>;
  isRevoked(grantId: string): boolean | Promise<boolean>;
  /** Synchronously checks all supplied IDs against one current owner-authority snapshot. */
  isRevokedNow(...grantIds: readonly string[]): boolean;
}

export interface ManagedSkillSource {
  readonly skillId: string;
  readonly skillDirectory: string;
  readonly sourceFile: string;
  readonly grantId: string;
  readonly directoryIdentity: ManagedFileResourceIdentity;
}

export interface ManagedSkillResources {
  read(input: {
    readonly callId: string;
    readonly skillId: string;
    readonly path: string;
  }): Promise<ManagedFileToolResult>;
}

export interface ManagedFileToolPort {
  readonly skillResources?: ManagedSkillResources;
  workspaceSearch(
    input: WorkspaceSearchInput,
    signal?: AbortSignal,
  ): Promise<ManagedFileToolResult>;
  glob(input: GlobInput, signal?: AbortSignal): Promise<ManagedFileToolResult>;
  read(input: {
    readonly callId: string;
    readonly path: string;
    readonly range?: FileReadRange;
  }): Promise<ManagedFileToolResult>;
  search(input: {
    readonly callId: string;
    readonly path: string;
    readonly query: string;
    readonly range: FileReadRange;
    readonly maxResults: number;
  }): Promise<ManagedFileToolResult>;
  edit(input: {
    readonly callId: string;
    readonly path: string;
    readonly expectedRevision: string;
    readonly replacement: string;
  }): Promise<ManagedFileToolResult>;
  /** The tier of a write to this path: `exec` for an address that acts on a running command. */
  readonly writeTier?: (path: string) => "read" | "write" | "exec";
  /** Lets a command name addresses: file-backed ones become real files; throws when one cannot be used. */
  readonly prepareCommand?: (call: CommandToolCall) => PreparedCommand | undefined;
  /** Queries a HAR capture the user attached; absent where the run may not (child runs). */
  readonly har?: (input: {
    readonly callId: string;
    readonly args: HarArguments;
  }) => Promise<HarCallResult>;
  /** Where a call's result is kept for the saved transcript; the ask and wait tools keep theirs here. */
  readonly originals?: OriginalStore;
  /** Present when the run may ask the person a question (interactive root runs only). */
  readonly askUser?: true;
  readonly write?: (input: {
    readonly callId: string;
    readonly path: string;
    readonly mode: "create" | "replace";
    readonly expectedRevision: string | null;
    readonly content: string;
  }) => Promise<ManagedFileToolResult>;
}

export interface ManagedFileAdmissionSnapshot {
  readonly text: string;
  readonly rootDirectory: string;
  readonly path: string;
  readonly grantId: string;
  readonly identity: ManagedFileResourceIdentity;
}

export type ManagedFileToolResult = ManagedFileResult & {
  readonly skillResource?: {
    readonly skillId: string;
    readonly sourceFile: string;
    readonly resourcePath: string;
  };
};

type ManagedFileResult =
  | WorkspaceSearchResult
  | GlobResult
  | {
      readonly status: "completed";
      readonly operation: "read-directory";
      readonly path: string;
      readonly text: string;
      readonly entries: number;
      readonly truncated: boolean;
    }
  | {
      readonly status: "completed";
      readonly operation: "read-image";
      readonly path: string;
      readonly mimeType: string;
      readonly bytes: number;
      /** Base64 image bytes; a kept original holds only the fields above. */
      readonly data?: string;
    }
  | {
      readonly status: "completed";
      readonly operation: "read-pdf";
      readonly path: string;
      readonly pages: number;
      readonly shown: readonly number[];
      readonly text: string;
      readonly truncated: boolean;
      readonly meta: Readonly<Record<string, string>>;
      readonly imageNote?: string;
      /** Page images as base64 PNG; a kept original holds only the fields above. */
      readonly images?: readonly {
        readonly page: number;
        readonly mimeType: string;
        readonly data: string;
      }[];
    }
  | { readonly status: "expired" }
  | {
      readonly status: "completed";
      readonly operation: "read";
      readonly text: string;
      readonly revision: string;
    }
  | {
      readonly status: "completed";
      readonly operation: "search";
      readonly offset: number;
      readonly requestedBytes: number;
      readonly bytesRead: number;
      readonly matches: readonly number[];
      readonly truncated: boolean;
      readonly diagnostic?: "nul-byte" | "invalid-utf-8";
      /** Regular-expression, case-insensitive and context searches: each matching line. */
      readonly lines?: readonly SearchLine[];
    }
  | ({
      readonly status: "completed";
      readonly operation: "read-range";
      readonly offset: number;
      readonly requestedBytes: number;
      readonly bytesRead: number;
      readonly eof: boolean;
    } & (
      | { readonly encoding: "utf-8"; readonly text: string }
      | {
          readonly encoding: "binary";
          readonly diagnostic: Extract<FileReadResult, { encoding: "binary" }>["diagnostic"];
        }
    ))
  | {
      readonly status: "completed";
      readonly operation: "edit";
      readonly revision: string;
      readonly review?: string;
      /** A caution for the model that does not change the outcome (the file looks generated). */
      readonly notice?: string;
    }
  | {
      readonly status: "rejected";
      readonly reason: string;
      /** The person or one of their settings forbade it; absent when the call only did not fit the file. */
      readonly forbidden?: true;
    }
  | {
      readonly status: "completed";
      readonly operation: "write";
      readonly mode: "create" | "replace";
      readonly revision: string;
      readonly review?: string;
      readonly notice?: string;
    }
  | {
      readonly status: "denied";
      readonly reason: "policy" | "revoked" | "approval" | "exists" | "missing";
      /** Why, when the model can correct the call. */
      readonly detail?: string;
    }
  | { readonly status: "stale"; readonly revision: string }
  | {
      readonly status: "reconcile";
      readonly reason: "result-unavailable" | "prior-effect" | "outcome-unknown";
      readonly recovery?: string;
    };

// Internal runtime checks are not an OS boundary against arbitrary same-account software.

export interface PermissionGrant {
  readonly id: string;
  readonly directory: string;
  readonly operations: ReadonlySet<"read" | "edit" | "write">;
}

export interface FileSnapshot {
  readonly bytes: Buffer;
  readonly revision: string;
  readonly mode: number;
  readonly identity: ManagedFileResourceIdentity;
}

export interface ManagedFileToolsInput {
  readonly root: string;
  readonly execution: ManagedFileExecution;
  readonly scope: JournalScope;
  readonly policy: ManagedFileUserPolicy;
  readonly owner: ManagedFileOwnerPort;
  readonly journal: Journal;
  readonly originalStore?: OriginalStore;
  readonly skillSources?: readonly ManagedSkillSource[];
  readonly askUser?: boolean;
  /** Where `@kind/...` paths of read, search and write resolve; absent: they are ordinary file names. */
  readonly addresses?: { readonly runtime: AddressRuntime; readonly run: AddressRun };
  /**
   * The root is a directory the session added, not the workspace: persistent consent is by
   * workspace-relative path, so an added root's consent path is absolute and matches no stored
   * grant (its calls always ask).
   */
  readonly addedRoot?: boolean;
  readonly consent?: {
    readonly enforcement: GrantEnforcement;
    readonly authority: AuthoritySnapshot;
  };
  /** Asks before a dotenv file is read, searched, edited or written; absent: dotenv files are not singled out. */
  readonly envFiles?: EnvFileGate;
}
