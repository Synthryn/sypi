import hostedGitInfo from "hosted-git-info";

/**
 * Parsed git URL information.
 */
export type GitSource = {
  /** Always "git" for git sources */
  type: "git";
  /** Clone URL (always valid for git clone, without ref suffix) */
  repo: string;
  /** Git host domain (e.g., "github.com") */
  host: string;
  /** Repository path (e.g., "user/repo") */
  path: string;
  /** Git ref (branch, tag, commit) if specified */
  ref?: string;
  /** True if ref was specified (package won't be auto-updated) */
  pinned: boolean;
};

function splitRef(url: string): { repo: string; ref?: string } | null {
  const scpLikeMatch = url.match(/^git@([^:]+):(.+)$/);
  if (scpLikeMatch) {
    const pathWithMaybeRef = scpLikeMatch[2] ?? "";
    const refSeparator = pathWithMaybeRef.indexOf("@");
    if (refSeparator < 0) return { repo: url };
    const repoPath = pathWithMaybeRef.slice(0, refSeparator);
    const ref = pathWithMaybeRef.slice(refSeparator + 1);
    if (!repoPath || !ref) return { repo: url };
    if (isUnsafeGitRef(ref)) return null;
    return {
      repo: `git@${scpLikeMatch[1] ?? ""}:${repoPath}`,
      ref,
    };
  }

  if (url.includes("://")) {
    try {
      const parsed = new URL(url);
      const pathWithMaybeRef = parsed.pathname.replace(/^\/+/, "");
      const refSeparator = pathWithMaybeRef.indexOf("@");
      if (refSeparator < 0) return { repo: url };
      const repoPath = pathWithMaybeRef.slice(0, refSeparator);
      const ref = pathWithMaybeRef.slice(refSeparator + 1);
      if (!repoPath || !ref) return { repo: url };
      if (isUnsafeGitRef(ref)) return null;
      parsed.pathname = `/${repoPath}`;
      return {
        repo: parsed.toString().replace(/\/$/, ""),
        ref,
      };
    } catch {
      return { repo: url };
    }
  }

  const slashIndex = url.indexOf("/");
  if (slashIndex < 0) {
    return { repo: url };
  }
  const host = url.slice(0, slashIndex);
  const pathWithMaybeRef = url.slice(slashIndex + 1);
  const refSeparator = pathWithMaybeRef.indexOf("@");
  if (refSeparator < 0) {
    return { repo: url };
  }
  const repoPath = pathWithMaybeRef.slice(0, refSeparator);
  const ref = pathWithMaybeRef.slice(refSeparator + 1);
  if (!repoPath || !ref) {
    return { repo: url };
  }
  if (isUnsafeGitRef(ref)) {
    return null;
  }
  return {
    repo: `${host}/${repoPath}`,
    ref,
  };
}

function decodeForValidation(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function hasUnsafeGitInstallPart(value: string, allowSlash: boolean): boolean {
  const decoded = decodeForValidation(value);
  if (decoded === null) {
    return true;
  }
  const candidates = [value, decoded];
  for (const candidate of candidates) {
    if (candidate.includes("\0") || candidate.includes("\\") || candidate.startsWith("/")) {
      return true;
    }
    if (!allowSlash && candidate.includes("/")) {
      return true;
    }
    if (candidate.split("/").includes("..")) {
      return true;
    }
  }
  return false;
}

function isUnsafeGitRef(ref: string): boolean {
  const decoded = decodeForValidation(ref);
  if (decoded === null) {
    return true;
  }
  for (const candidate of [ref, decoded]) {
    // Leading dash is a git option, not a ref; whitespace/control chars and
    // backslashes can break out of the ref argument in a shell command.
    const hasControlOrBreakoutChar =
      Array.from(candidate).some((char) => char.charCodeAt(0) < 0x20) || /[\s\\]/.test(candidate);
    if (candidate.startsWith("-") || hasControlOrBreakoutChar) {
      return true;
    }
    if (candidate.split("/").includes("..")) {
      return true;
    }
  }
  return false;
}

function buildGitSource(args: {
  repo: string;
  host: string;
  path: string;
  ref: string | undefined;
}): GitSource | null {
  if (args.path.startsWith("/")) {
    return null;
  }
  const normalizedPath = args.path.replace(/\.git$/, "").replace(/^\/+/, "");
  if (!args.host || !normalizedPath || normalizedPath.split("/").length < 2) {
    return null;
  }
  if (hasUnsafeGitInstallPart(args.host, false) || hasUnsafeGitInstallPart(normalizedPath, true)) {
    return null;
  }
  if (args.ref !== undefined && isUnsafeGitRef(args.ref)) {
    return null;
  }

  return {
    type: "git",
    repo: args.repo,
    host: args.host,
    path: normalizedPath,
    ...(args.ref === undefined ? {} : { ref: args.ref }),
    pinned: Boolean(args.ref),
  };
}

function parseGenericGitUrl(url: string): GitSource | null {
  const split = splitRef(url);
  if (split === null) {
    return null;
  }
  const { repo: repoWithoutRef, ref } = split;
  let repo = repoWithoutRef;
  let host = "";
  let path = "";

  const scpLikeMatch = repoWithoutRef.match(/^git@([^:]+):(.+)$/);
  if (scpLikeMatch) {
    host = scpLikeMatch[1] ?? "";
    path = scpLikeMatch[2] ?? "";
  } else if (
    repoWithoutRef.startsWith("https://") ||
    repoWithoutRef.startsWith("http://") ||
    repoWithoutRef.startsWith("ssh://") ||
    repoWithoutRef.startsWith("git://")
  ) {
    try {
      const parsed = new URL(repoWithoutRef);
      host = parsed.hostname;
      path = parsed.pathname.replace(/^\/+/, "");
    } catch {
      return null;
    }
  } else {
    const slashIndex = repoWithoutRef.indexOf("/");
    if (slashIndex < 0) {
      return null;
    }
    host = repoWithoutRef.slice(0, slashIndex);
    path = repoWithoutRef.slice(slashIndex + 1);
    if (!host.includes(".") && host !== "localhost") {
      return null;
    }
    repo = `https://${repoWithoutRef}`;
  }

  return buildGitSource({ repo, host, path, ref });
}

/**
 * Parse git source into a GitSource.
 *
 * Rules:
 * - With git: prefix, accept all historical shorthand forms. The prefix is
 *   `git:` followed by a non-slash so a `git://` protocol URL is not treated
 *   as shorthand (its scheme would be stripped and the URL mangled).
 * - Without git: prefix, only accept explicit protocol URLs.
 */
export function parseGitUrl(source: string): GitSource | null {
  const trimmed = source.trim();
  const hasGitPrefix = /^git:[^/]/u.test(trimmed);
  const url = hasGitPrefix ? trimmed.slice(4).trim() : trimmed;

  if (!hasGitPrefix && !/^(https?|ssh|git):\/\//i.test(url)) {
    return null;
  }

  const split = splitRef(url);
  if (split === null) {
    return null;
  }

  const hostedCandidates = [split.ref ? `${split.repo}#${split.ref}` : undefined, url].filter(
    (value): value is string => Boolean(value),
  );
  for (const candidate of hostedCandidates) {
    const info = hostedGitInfo.fromUrl(candidate);
    if (info) {
      if (split.ref && info.project?.includes("@")) {
        continue;
      }
      const useHttpsPrefix =
        !split.repo.startsWith("http://") &&
        !split.repo.startsWith("https://") &&
        !split.repo.startsWith("ssh://") &&
        !split.repo.startsWith("git://") &&
        !split.repo.startsWith("git@");
      const built = buildGitSource({
        repo: useHttpsPrefix ? `https://${split.repo}` : split.repo,
        host: info.domain || "",
        path: `${info.user}/${info.project}`,
        ref: info.committish || split.ref || undefined,
      });
      // hosted-git-info matches more loosely than this parser's safety rules;
      // a host it half-recognizes (for example a git:// URL to an unknown
      // host) must fall through to the generic protocol path, not end the
      // parse in a refusal.
      if (built !== null) return built;
    }
  }

  const httpsCandidates = [
    split.ref ? `https://${split.repo}#${split.ref}` : undefined,
    `https://${url}`,
  ].filter((value): value is string => Boolean(value));
  for (const candidate of httpsCandidates) {
    const info = hostedGitInfo.fromUrl(candidate);
    if (info) {
      if (split.ref && info.project?.includes("@")) {
        continue;
      }
      const built = buildGitSource({
        repo: `https://${split.repo}`,
        host: info.domain || "",
        path: `${info.user}/${info.project}`,
        ref: info.committish || split.ref || undefined,
      });
      if (built !== null) return built;
    }
  }

  return parseGenericGitUrl(url);
}
