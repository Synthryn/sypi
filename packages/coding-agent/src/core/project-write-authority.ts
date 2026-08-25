import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { withFileMutationQueues } from "./tools/file-mutation-queue.ts";

export interface ProjectWriteTrust {
  readonly projectRoot: string;
  readonly projectTrusted: boolean;
}

export interface ProjectWriteAuthorityRequest extends ProjectWriteTrust {
  readonly requestedPath: string;
  readonly absolutePath: string;
  readonly canonicalProjectRoot: string;
  readonly canonicalPath: string;
  readonly relativePath: string;
}

export type ProjectWriteAuthorityVerdict =
  | { readonly outcome: "allow" }
  | { readonly outcome: "reject"; readonly reason: string };

export interface ProjectWriteAuthority {
  resolveTrust(): ProjectWriteTrust | Promise<ProjectWriteTrust>;
  authorize(
    request: ProjectWriteAuthorityRequest,
  ): ProjectWriteAuthorityVerdict | Promise<ProjectWriteAuthorityVerdict>;
}

/** Host-provided consent seam. AgentSession supplies the authoritative project root and trust state. */
export interface ProjectWriteConsentProvider {
  authorize(
    request: ProjectWriteAuthorityRequest,
  ): ProjectWriteAuthorityVerdict | Promise<ProjectWriteAuthorityVerdict>;
}

export interface ProjectWritePathFs {
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<{ isSymbolicLink(): boolean }>;
}

const nodeFs: ProjectWritePathFs = { realpath, lstat };

export interface AuthorizeProjectWriteOptions {
  readonly authority: ProjectWriteAuthority;
  readonly fs?: ProjectWritePathFs;
}

export type ProjectWriteAuthorizationErrorCode =
  | "invalid-request"
  | "outside-project"
  | "unresolvable-symlink"
  | "unauthorized";

export class ProjectWriteAuthorizationError extends Error {
  readonly code: ProjectWriteAuthorizationErrorCode;

  constructor(
    message: string,
    code: ProjectWriteAuthorizationErrorCode,
    options?: { cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ProjectWriteAuthorizationError";
    this.code = code;
  }
}

function isMissingPathError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isContained(root: string, target: string): boolean {
  const pathFromRoot = relative(root, target);
  return (
    pathFromRoot === "" ||
    (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot))
  );
}

async function canonicalizeWritePath(path: string, fs: ProjectWritePathFs): Promise<string> {
  const missingSegments: string[] = [];
  let candidate = path;
  for (;;) {
    try {
      return resolve(await fs.realpath(candidate), ...missingSegments.toReversed());
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }

    try {
      const entry = await fs.lstat(candidate);
      if (entry.isSymbolicLink()) {
        throw new ProjectWriteAuthorizationError(
          `Write target crosses an unresolvable symbolic link: ${candidate}`,
          "unresolvable-symlink",
        );
      }
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }

    const parent = resolve(candidate, "..");
    if (parent === candidate) {
      throw new ProjectWriteAuthorizationError(
        `No existing ancestor could be resolved for write target: ${path}`,
        "invalid-request",
      );
    }
    missingSegments.push(candidate.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
    candidate = parent;
  }
}

function validateTrust(value: ProjectWriteTrust): ProjectWriteTrust {
  if (
    typeof value !== "object" ||
    value === null ||
    typeof value.projectRoot !== "string" ||
    value.projectRoot.trim() === "" ||
    typeof value.projectTrusted !== "boolean"
  ) {
    throw new ProjectWriteAuthorizationError(
      "Project write trust resolver returned an invalid decision",
      "invalid-request",
    );
  }
  return { projectRoot: value.projectRoot, projectTrusted: value.projectTrusted };
}

function validateRequestedPath(path: string): void {
  if (typeof path !== "string" || path.trim() === "" || path.includes("\0")) {
    throw new ProjectWriteAuthorizationError("Project write path is invalid", "invalid-request");
  }
}

function validateVerdict(value: ProjectWriteAuthorityVerdict): ProjectWriteAuthorityVerdict {
  if (typeof value !== "object" || value === null) {
    throw new ProjectWriteAuthorizationError(
      "Project write authority returned an invalid verdict",
      "unauthorized",
    );
  }
  if (value.outcome === "allow") return value;
  if (
    value.outcome === "reject" &&
    typeof value.reason === "string" &&
    value.reason.trim() !== ""
  ) {
    return value;
  }
  throw new ProjectWriteAuthorizationError(
    "Project write authority returned an invalid verdict",
    "unauthorized",
  );
}

async function resolveProjectWriteRequests(
  paths: readonly string[],
  options: AuthorizeProjectWriteOptions,
): Promise<ProjectWriteAuthorityRequest[]> {
  if (paths.length === 0) {
    throw new ProjectWriteAuthorizationError(
      "Project write request contains no paths",
      "invalid-request",
    );
  }
  const fs = options.fs ?? nodeFs;
  const trust = validateTrust(await options.authority.resolveTrust());
  const projectRoot = resolve(trust.projectRoot);
  const canonicalProjectRoot = await fs.realpath(projectRoot);
  const requests: ProjectWriteAuthorityRequest[] = [];

  for (const requestedPath of paths) {
    validateRequestedPath(requestedPath);
    const absolutePath = resolve(projectRoot, requestedPath);
    if (!isContained(projectRoot, absolutePath)) {
      throw new ProjectWriteAuthorizationError(
        `Write target is outside the project: ${requestedPath}`,
        "outside-project",
      );
    }
    const canonicalPath = await canonicalizeWritePath(absolutePath, fs);
    if (!isContained(canonicalProjectRoot, canonicalPath)) {
      throw new ProjectWriteAuthorizationError(
        `Write target resolves outside the project: ${requestedPath}`,
        "outside-project",
      );
    }
    requests.push({
      projectRoot: trust.projectRoot,
      projectTrusted: trust.projectTrusted,
      requestedPath,
      absolutePath,
      canonicalProjectRoot,
      canonicalPath,
      relativePath: relative(canonicalProjectRoot, canonicalPath) || ".",
    });
  }
  if (new Set(requests.map((request) => request.canonicalPath)).size !== requests.length) {
    throw new ProjectWriteAuthorizationError(
      "Project write request contains duplicate target paths",
      "invalid-request",
    );
  }
  return requests;
}

async function authorizeRequests(
  requests: readonly ProjectWriteAuthorityRequest[],
  authority: ProjectWriteAuthority,
): Promise<void> {
  for (const request of requests) {
    const verdict = validateVerdict(await authority.authorize(request));
    if (verdict.outcome === "reject") {
      throw new ProjectWriteAuthorizationError(verdict.reason, "unauthorized");
    }
  }
}

const RETRY_STABLE_PATHS = Symbol("retry-stable-project-write-paths");

function sameAuthorizationScope(
  expected: readonly ProjectWriteAuthorityRequest[],
  current: readonly ProjectWriteAuthorityRequest[],
): boolean {
  return (
    expected.length === current.length &&
    expected.every((request, index) => {
      const next = current[index];
      return (
        next !== undefined &&
        request.canonicalProjectRoot === next.canonicalProjectRoot &&
        request.canonicalPath === next.canonicalPath &&
        request.projectTrusted === next.projectTrusted
      );
    })
  );
}

export async function withAuthorizedProjectWrites<T>(
  paths: readonly string[],
  options: AuthorizeProjectWriteOptions,
  operation: (requests: readonly ProjectWriteAuthorityRequest[]) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const expected = await resolveProjectWriteRequests(paths, options);
    const result = await withFileMutationQueues(
      expected.map((request) => request.canonicalPath),
      async () => {
        const current = await resolveProjectWriteRequests(paths, options);
        if (!sameAuthorizationScope(expected, current)) {
          return RETRY_STABLE_PATHS;
        }
        await authorizeRequests(current, options.authority);
        const final = await resolveProjectWriteRequests(paths, options);
        if (!sameAuthorizationScope(current, final)) {
          throw new ProjectWriteAuthorizationError(
            "Project write targets changed during authorization",
            "unauthorized",
          );
        }
        return operation(final);
      },
    );
    if (result !== RETRY_STABLE_PATHS) return result;
  }
  throw new ProjectWriteAuthorizationError(
    "Project write targets changed while authorization was pending",
    "unauthorized",
  );
}
