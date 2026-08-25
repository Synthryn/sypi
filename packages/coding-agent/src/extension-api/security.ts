/**
 * Security surface: the bounded safe-HTTP contract, write-intent analysis and
 * project write authority, and secret masking for text blobs.
 */

// ── safe HTTP ──

/** Typed failure from a bounded safe-HTTP fetch. */
export { SafeHttpError } from "../core/safe-http.ts";
/** Bounded public HTTP request and response contracts. */
export type { SafeHttpRequest, SafeHttpResponse } from "../core/safe-http.ts";
/** Why an IP literal must be refused (loopback/private/link-local/...), or undefined if public. */
export { safeHttpAddressBlockReason } from "../core/safe-http.ts";

// ── write intent and project write authority ──

/** One write a command performs, with the reason it was detected. */
export type { WriteIntent } from "../core/write-intent.ts";
/** Tokenize a shell command for write-intent analysis. */
export { tokenizeCommand } from "../core/write-intent.ts";
/** Whether a target path is inside one of the roots. */
export { isInsideRoots } from "../core/write-intent.ts";
/** Extend roots with symlink aliases so analysis sees real paths. */
export { withSymlinkAliases } from "../core/write-intent.ts";
/** Analyze a shell command's write intents without executing it. */
export { analyzeWriteIntent } from "../core/write-intent.ts";
/** Authority types for host-owned project write trust. */
export type {
  ProjectWriteAuthority,
  ProjectWriteAuthorityRequest,
  ProjectWriteAuthorityVerdict,
  ProjectWriteTrust,
  AuthorizeProjectWriteOptions,
} from "../core/project-write-authority.ts";
/** Error thrown when a write lacks project authority. */
export { ProjectWriteAuthorizationError } from "../core/project-write-authority.ts";
/** Run a function with project-write authority applied. */
export { withAuthorizedProjectWrites } from "../core/project-write-authority.ts";

// ── secret masking ──

/** Mask every secret-shaped value in a text blob, keys/structure intact. */
export { maskContent } from "../core/secrets.ts";
