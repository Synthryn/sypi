import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AuthorizeProjectWriteOptions,
  type ProjectWriteAuthority,
  type ProjectWriteAuthorityRequest,
  ProjectWriteAuthorizationError,
  type ProjectWritePathFs,
  withAuthorizedProjectWrites,
} from "../src/core/project-write-authority.ts";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sypi-project-write-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function authority(
  projectRoot: string,
  authorize: ProjectWriteAuthority["authorize"] = () => ({ outcome: "allow" }),
  projectTrusted = false,
): ProjectWriteAuthority {
  return {
    resolveTrust: () => ({ projectRoot, projectTrusted }),
    authorize,
  };
}

async function authorizeProjectWritePaths(
  paths: readonly string[],
  options: AuthorizeProjectWriteOptions,
): Promise<readonly ProjectWriteAuthorityRequest[]> {
  return withAuthorizedProjectWrites(paths, options, async (requests) => requests);
}

async function authorizeProjectWritePath(
  path: string,
  options: AuthorizeProjectWriteOptions,
): Promise<ProjectWriteAuthorityRequest> {
  const requests = await authorizeProjectWritePaths([path], options);
  const request = requests[0];
  if (request === undefined) throw new Error("missing authorized request");
  return request;
}

describe("project write authorization", () => {
  it("revalidates trust inside the queue and authorizes every canonical target", async () => {
    const projectRoot = await tempDir();
    await mkdir(join(projectRoot, "src"));
    await writeFile(join(projectRoot, "src", "existing.ts"), "old\n");
    const resolveTrust = vi.fn<() => { projectRoot: string; projectTrusted: boolean }>(() => ({
      projectRoot,
      projectTrusted: false,
    }));
    const authorize = vi.fn<(_request: ProjectWriteAuthorityRequest) => { outcome: "allow" }>(
      () => ({
        outcome: "allow",
      }),
    );

    const targets = await authorizeProjectWritePaths(["src/existing.ts", "src/new.ts"], {
      authority: { resolveTrust, authorize },
    });

    expect(resolveTrust).toHaveBeenCalledTimes(3);
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(targets.map((target) => target.canonicalPath)).toEqual([
      await realpath(join(projectRoot, "src", "existing.ts")),
      join(await realpath(join(projectRoot, "src")), "new.ts"),
    ]);
    expect(targets.map((target) => target.relativePath)).toEqual(["src/existing.ts", "src/new.ts"]);
    expect(targets.every((target) => target.projectTrusted === false)).toBe(true);
  });

  it("fails closed when explicit authority rejects a target", async () => {
    const projectRoot = await tempDir();
    const authorize = vi.fn<
      (
        request: ProjectWriteAuthorityRequest,
      ) => { outcome: "allow" } | { outcome: "reject"; reason: string }
    >((request) =>
      request.requestedPath === "blocked.ts"
        ? { outcome: "reject", reason: "write requires approval" }
        : { outcome: "allow" },
    );

    await expect(
      authorizeProjectWritePaths(["allowed.ts", "blocked.ts"], {
        authority: authority(projectRoot, authorize),
      }),
    ).rejects.toMatchObject({ code: "unauthorized", message: "write requires approval" });
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it("rejects traversal and absolute paths outside the project before authority", async () => {
    const projectRoot = await tempDir();
    const outside = await tempDir();
    const authorize = vi.fn<() => { outcome: "allow" }>(() => ({ outcome: "allow" }));
    const options = { authority: authority(projectRoot, authorize) };

    await expect(authorizeProjectWritePath("../escape.ts", options)).rejects.toMatchObject({
      code: "outside-project",
    });
    await expect(
      authorizeProjectWritePath(join(outside, "escape.ts"), options),
    ).rejects.toMatchObject({
      code: "outside-project",
    });
    expect(authorize).not.toHaveBeenCalled();
  });

  it("preflights the complete batch before any authority callback", async () => {
    const projectRoot = await tempDir();
    const authorize = vi.fn<() => { outcome: "allow" }>(() => ({ outcome: "allow" }));

    await expect(
      authorizeProjectWritePaths(["safe.ts", "../escape.ts"], {
        authority: authority(projectRoot, authorize),
      }),
    ).rejects.toMatchObject({ code: "outside-project" });
    expect(authorize).not.toHaveBeenCalled();
  });

  it("allows an absolute path only when it remains inside the project", async () => {
    const projectRoot = await tempDir();
    const requestedPath = join(projectRoot, "nested", "file.ts");
    const target = await authorizeProjectWritePath(requestedPath, {
      authority: authority(projectRoot),
    });

    expect(isAbsolute(target.canonicalPath)).toBe(true);
    expect(target.canonicalPath).toBe(join(await realpath(projectRoot), "nested", "file.ts"));
  });

  it("rejects an existing directory symlink that escapes the project", async () => {
    const projectRoot = await tempDir();
    const outside = await tempDir();
    await symlink(
      outside,
      join(projectRoot, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );

    await expect(
      authorizeProjectWritePath("linked/new.ts", { authority: authority(projectRoot) }),
    ).rejects.toMatchObject({ code: "outside-project" });
  });

  it.skipIf(process.platform === "win32")(
    "rejects a file symlink that escapes the project",
    async () => {
      const projectRoot = await tempDir();
      const outside = await tempDir();
      const outsideFile = join(outside, "outside.ts");
      await writeFile(outsideFile, "outside\n");
      await symlink(outsideFile, join(projectRoot, "linked.ts"), "file");

      await expect(
        authorizeProjectWritePath("linked.ts", { authority: authority(projectRoot) }),
      ).rejects.toMatchObject({ code: "outside-project" });
      expect(await readFile(outsideFile, "utf8")).toBe("outside\n");
    },
  );

  it("accepts an internal symlink and returns the canonical mutation path", async () => {
    const projectRoot = await tempDir();
    await mkdir(join(projectRoot, "actual"));
    await symlink(
      join(projectRoot, "actual"),
      join(projectRoot, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const target = await authorizeProjectWritePath("linked/new.ts", {
      authority: authority(projectRoot),
    });

    expect(target.canonicalPath).toBe(join(await realpath(join(projectRoot, "actual")), "new.ts"));
    expect(target.relativePath).toBe("actual/new.ts");
  });

  it("does not enter the mutation operation when a symlink changes during authorization", async () => {
    const projectRoot = await tempDir();
    const outside = await tempDir();
    const actual = join(projectRoot, "actual");
    const linked = join(projectRoot, "linked");
    await mkdir(actual);
    await symlink(actual, linked, process.platform === "win32" ? "junction" : "dir");
    const operation = vi.fn<() => Promise<undefined>>(async () => undefined);
    const authorize = vi.fn<() => Promise<{ outcome: "allow" }>>(async () => {
      await rm(linked);
      await symlink(outside, linked, process.platform === "win32" ? "junction" : "dir");
      return { outcome: "allow" };
    });

    await expect(
      withAuthorizedProjectWrites(
        ["linked/new.ts"],
        { authority: authority(projectRoot, authorize) },
        operation,
      ),
    ).rejects.toMatchObject({ code: "outside-project" });
    expect(operation).not.toHaveBeenCalled();
  });

  it("rejects a broken symlink instead of treating it as a missing file", async () => {
    const projectRoot = await tempDir();
    await symlink(join(projectRoot, "missing-target"), join(projectRoot, "broken"), "file");

    await expect(
      authorizeProjectWritePath("broken", { authority: authority(projectRoot) }),
    ).rejects.toMatchObject({ code: "unresolvable-symlink" });
  });

  it("uses the injected path filesystem boundary", async () => {
    const projectRoot = resolve("/project");
    const realpathCalls: string[] = [];
    const lstatCalls: string[] = [];
    const fs: ProjectWritePathFs = {
      realpath: async (path) => {
        realpathCalls.push(path);
        if (path === projectRoot || path === join(projectRoot, "src")) return path;
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
      lstat: async (path) => {
        lstatCalls.push(path);
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    };

    const result = await authorizeProjectWritePath("src/new.ts", {
      authority: authority(projectRoot),
      fs,
    });

    expect(result.canonicalPath).toBe(join(projectRoot, "src", "new.ts"));
    const expectedRealpathCalls = [
      projectRoot,
      join(projectRoot, "src", "new.ts"),
      join(projectRoot, "src"),
    ];
    expect(realpathCalls).toEqual([
      ...expectedRealpathCalls,
      ...expectedRealpathCalls,
      ...expectedRealpathCalls,
    ]);
    expect(lstatCalls).toEqual(Array(3).fill(join(projectRoot, "src", "new.ts")));
  });

  it("fails closed on malformed trust and authority results", async () => {
    const projectRoot = await tempDir();
    const invalidTrust = {
      resolveTrust: () => ({ projectRoot, projectTrusted: "yes" }),
      authorize: () => ({ outcome: "allow" as const }),
    } as unknown as ProjectWriteAuthority;
    await expect(
      authorizeProjectWritePath("file.ts", { authority: invalidTrust }),
    ).rejects.toBeInstanceOf(ProjectWriteAuthorizationError);

    const invalidAuthority = authority(projectRoot, (() => ({
      outcome: "maybe",
    })) as unknown as ProjectWriteAuthority["authorize"]);
    await expect(
      authorizeProjectWritePath("file.ts", { authority: invalidAuthority }),
    ).rejects.toMatchObject({ code: "unauthorized" });
  });
});
