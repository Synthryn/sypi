import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { NodeExecutionEnv } from "../../src/harness/env/nodejs.ts";
import { JsonlSessionRepo } from "../../src/harness/session/jsonl-repo.ts";
import type { JsonlSessionMetadata } from "../../src/harness/types.ts";
import { InMemorySessionRepo } from "../../src/harness/session/memory-repo.ts";
import { createAssistantMessage, createTempDir, createUserMessage } from "./session-test-utils.ts";

describe("InMemorySessionRepo", () => {
  it("opens, deletes, and forks by metadata", async () => {
    const repo = new InMemorySessionRepo();
    const session = await repo.create({ id: "session-1" });
    const metadata = await session.getMetadata();
    const user1 = await session.appendMessage(createUserMessage("one"));
    const assistant1 = await session.appendMessage(createAssistantMessage("two"));
    const user2 = await session.appendMessage(createUserMessage("three"));
    expect(await repo.open(metadata)).toBe(session);
    expect((await repo.list()).map((info) => info.id)).toEqual(["session-1"]);
    const fork = await repo.fork(metadata, { entryId: user2, id: "session-2" });
    expect((await fork.getEntries()).map((entry) => entry.id)).toEqual([user1, assistant1]);
    const fullFork = await repo.fork(metadata, { id: "session-3" });
    expect((await fullFork.getEntries()).map((entry) => entry.id)).toEqual([
      user1,
      assistant1,
      user2,
    ]);
    await repo.delete(metadata);
    await expect(repo.open(metadata)).rejects.toThrow("Session not found: session-1");
  });
});

describe("JsonlSessionRepo", () => {
  it("stores sessions below encoded cwd directories and lists by cwd", async () => {
    const root = createTempDir();
    const env = new NodeExecutionEnv({ cwd: root });
    const cwd = "/tmp/my-project";
    const otherCwd = "/tmp/other-project";
    const repo = new JsonlSessionRepo({ fs: env, sessionsRoot: root });
    const session = await repo.create({ cwd, id: "019de8c2-de29-73e9-ae0c-e134db34c447" });
    const otherSession = await repo.create({ cwd: otherCwd, id: "other-session" });
    const metadata = await session.getMetadata();
    const otherMetadata = await otherSession.getMetadata();
    expect(metadata.path).toContain("--tmp-my-project--");
    expect(otherMetadata.path).toContain("--tmp-other-project--");
    expect(existsSync(metadata.path)).toBe(true);
    expect((await repo.list({ cwd })).map((sessionMetadata) => sessionMetadata.id)).toEqual([
      metadata.id,
    ]);
    expect((await repo.list()).map((sessionMetadata) => sessionMetadata.id).toSorted()).toEqual(
      [metadata.id, otherMetadata.id].toSorted(),
    );
  });

  it("opens, deletes, and forks by metadata", async () => {
    const root = createTempDir();
    const env = new NodeExecutionEnv({ cwd: root });
    const repo = new JsonlSessionRepo({ fs: env, sessionsRoot: root });
    const source = await repo.create({ cwd: "/tmp/source", id: "source-session" });
    const sourceMetadata = await source.getMetadata();
    const user1 = await source.appendMessage(createUserMessage("one"));
    const assistant1 = await source.appendMessage(createAssistantMessage("two"));
    const user2 = await source.appendMessage(createUserMessage("three"));
    await expect((await repo.open(sourceMetadata)).getMetadata()).resolves.toEqual(sourceMetadata);
    const fork = await repo.fork(sourceMetadata, {
      cwd: "/tmp/target",
      id: "fork-session",
      entryId: user2,
    });
    const forkMetadata = await fork.getMetadata();
    expect(forkMetadata.cwd).toBe("/tmp/target");
    expect(forkMetadata.parentSessionPath).toBe(sourceMetadata.path);
    expect((await fork.getEntries()).map((entry) => entry.id)).toEqual([user1, assistant1]);
    const fullFork = await repo.fork(sourceMetadata, {
      cwd: "/tmp/target",
      id: "full-fork-session",
    });
    expect((await fullFork.getEntries()).map((entry) => entry.id)).toEqual([
      user1,
      assistant1,
      user2,
    ]);
    await repo.delete(sourceMetadata);
    expect(existsSync(sourceMetadata.path)).toBe(false);
    await expect(repo.open(sourceMetadata)).rejects.toThrow("Session not found");
  });

  it("persists header metadata through create, list, and fork", async () => {
    const root = createTempDir();
    const env = new NodeExecutionEnv({ cwd: root });
    const repo = new JsonlSessionRepo({ fs: env, sessionsRoot: root });
    const source = await repo.create({
      cwd: "/tmp/source",
      id: "source-session",
      metadata: { profile: "reviewer" },
    });
    const sourceMetadata = await source.getMetadata();
    expect(sourceMetadata.metadata).toEqual({ profile: "reviewer" });
    expect((await repo.list({ cwd: "/tmp/source" })).map((listed) => listed.metadata)).toEqual([
      { profile: "reviewer" },
    ]);
    const fork = await repo.fork(sourceMetadata, { cwd: "/tmp/target", id: "fork-session" });
    expect((await fork.getMetadata()).metadata).toEqual({ profile: "reviewer" });
    const overridden = await repo.fork(sourceMetadata, {
      cwd: "/tmp/target",
      id: "overridden-session",
      metadata: { profile: "writer" },
    });
    expect((await overridden.getMetadata()).metadata).toEqual({ profile: "writer" });
  });

  it("surfaces a truncated session file as damaged instead of dropping it from the listing", async () => {
    const root = createTempDir();
    const env = new NodeExecutionEnv({ cwd: root });
    const cwd = "/tmp/damaged-project";
    const repo = new JsonlSessionRepo({ fs: env, sessionsRoot: root });
    const session = await repo.create({ cwd, id: "readable-session" });
    const sessionDir = dirname((await session.getMetadata()).path);
    const truncatedPath = join(sessionDir, "2024-01-01T00-00-00-000Z_truncated-session.jsonl");
    writeFileSync(truncatedPath, '{"type":"sess');

    const listed = await repo.list({ cwd });
    expect(listed.map((entry) => entry.id).toSorted()).toEqual(
      ["readable-session", "truncated-session"].toSorted(),
    );
    const readable = listed.find((entry) => entry.id === "readable-session");
    expect(readable?.damaged).toBeUndefined();
    const damaged = listed.find((entry) => entry.id === "truncated-session");
    expect(damaged?.damaged).toBeDefined();
    expect(damaged?.path).toBe(truncatedPath);
  });

  it("rejects session ids that would address a file outside the sessions root", async () => {
    const root = createTempDir();
    // Nested so that an id escaping the sessions root still lands inside the
    // temp dir: a regression pollutes the fixture, never the wider filesystem.
    const sessionsRoot = join(root, "nested", "sessions");
    const env = new NodeExecutionEnv({ cwd: root });
    const repo = new JsonlSessionRepo({ fs: env, sessionsRoot });
    const cwd = "/tmp/traversal-project";
    const source = await repo.create({ cwd, id: "source-session" });
    const sourceMetadata = await source.getMetadata();
    const sessionDir = dirname(sourceMetadata.path);

    for (const id of [
      "../../../../escaped",
      "../../../../../escaped-higher",
      "..",
      "sub/escaped",
      "/etc/passwd",
      "",
      " spaced",
      "trailing-dot.",
    ]) {
      await expect(repo.create({ cwd, id })).rejects.toThrow("Invalid session id");
      await expect(repo.fork(sourceMetadata, { cwd, id })).rejects.toThrow("Invalid session id");
    }

    expect(readdirSync(root, { recursive: true }).map(String).toSorted()).toEqual(
      [
        "nested",
        join("nested", "sessions"),
        relative(realpathSync(root), sessionDir),
        relative(realpathSync(root), sourceMetadata.path),
      ].toSorted(),
    );
  });

  it("refuses to open or delete session files outside the sessions root", async () => {
    const root = createTempDir();
    const sessionsRoot = join(root, "nested", "sessions");
    const env = new NodeExecutionEnv({ cwd: root });
    const repo = new JsonlSessionRepo({ fs: env, sessionsRoot });
    const outsidePath = join(root, "outside.jsonl");
    const header = {
      type: "session",
      version: 3,
      id: "outside-session",
      timestamp: "2024-01-01T00:00:00.000Z",
      cwd: "/tmp/outside-project",
    };
    writeFileSync(outsidePath, `${JSON.stringify(header)}\n`);

    for (const path of [outsidePath, `${sessionsRoot}/../outside.jsonl`]) {
      const metadata: JsonlSessionMetadata = {
        id: "outside-session",
        createdAt: header.timestamp,
        cwd: header.cwd,
        path,
      };
      await expect(repo.open(metadata)).rejects.toThrow("outside the sessions root");
      await expect(repo.delete(metadata)).rejects.toThrow("outside the sessions root");
    }

    expect(existsSync(outsidePath)).toBe(true);
  });

  it("refuses symlinked session files and excludes them from listings", async () => {
    const root = createTempDir();
    const sessionsRoot = join(root, "sessions");
    const env = new NodeExecutionEnv({ cwd: root });
    const repo = new JsonlSessionRepo({ fs: env, sessionsRoot });
    const cwd = "/tmp/symlink-file-project";
    const session = await repo.create({ cwd, id: "safe-session" });
    const sessionDir = dirname((await session.getMetadata()).path);
    const outsidePath = join(root, "outside.jsonl");
    const linkPath = join(sessionDir, "2026-01-01T00-00-00-000Z_linked-session.jsonl");
    const header = {
      type: "session",
      version: 3,
      id: "linked-session",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd,
    };
    writeFileSync(outsidePath, `${JSON.stringify(header)}\n`);
    symlinkSync(outsidePath, linkPath);
    const metadata: JsonlSessionMetadata = {
      id: header.id,
      createdAt: header.timestamp,
      cwd,
      path: linkPath,
    };

    await expect(repo.open(metadata)).rejects.toThrow("cannot be a symlink");
    await expect(repo.delete(metadata)).rejects.toThrow("cannot be a symlink");
    expect((await repo.list({ cwd })).map((entry) => entry.id)).toEqual(["safe-session"]);
    expect(existsSync(outsidePath)).toBe(true);
  });

  it("refuses a symlinked cwd directory before creating a session file", async () => {
    const root = createTempDir();
    const sessionsRoot = join(root, "sessions");
    const outsideDir = join(root, "outside");
    mkdirSync(sessionsRoot);
    mkdirSync(outsideDir);
    symlinkSync(outsideDir, join(sessionsRoot, "--tmp-symlink-dir-project--"));
    const repo = new JsonlSessionRepo({
      fs: new NodeExecutionEnv({ cwd: root }),
      sessionsRoot,
    });

    await expect(
      repo.create({ cwd: "/tmp/symlink-dir-project", id: "blocked-session" }),
    ).rejects.toThrow("cannot be a symlink");
    expect(readdirSync(outsideDir)).toEqual([]);
  });
});
