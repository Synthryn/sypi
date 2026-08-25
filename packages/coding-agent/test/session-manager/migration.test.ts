import type * as cryptoModule from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type FileEntry, migrateSessionEntries } from "../../src/core/session-manager.ts";

// Scriptable id source so a test can force generateId draws to collide.
const uuidQueue: string[] = [];
vi.mock("crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof cryptoModule>();
  return {
    ...actual,
    randomUUID: () => uuidQueue.shift() ?? actual.randomUUID(),
  };
});

describe("migrateSessionEntries", () => {
  afterEach(() => {
    uuidQueue.length = 0;
  });
  it("should add id/parentId to v1 entries", () => {
    const entries: FileEntry[] = [
      { type: "session", id: "sess-1", timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" },
      {
        type: "message",
        timestamp: "2025-01-01T00:00:01Z",
        message: { role: "user", content: "hi", timestamp: 1 },
      },
      {
        type: "message",
        timestamp: "2025-01-01T00:00:02Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "hello" }],
          api: "test",
          provider: "test",
          model: "test",
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
          stopReason: "stop",
          timestamp: 2,
        },
      },
    ] as FileEntry[];

    migrateSessionEntries(entries);

    // Header should have version set after the additive token/retry ledger migration.
    expect(entries[0]).toMatchObject({ version: 4 });

    // Entries should have id/parentId
    const msg1 = entries[1] as unknown as { id: string; parentId: string | null };
    const msg2 = entries[2] as unknown as { id: string; parentId: string | null };

    expect(msg1.id).toBeDefined();
    expect(msg1.id.length).toBe(8);
    expect(msg1.parentId).toBeNull();

    expect(msg2.id).toBeDefined();
    expect(msg2.id.length).toBe(8);
    expect(msg2.parentId).toBe(msg1.id);
  });

  it("rejects a colliding id draw instead of assigning it twice", () => {
    // First two draws share the 8-char prefix; the collision check must skip
    // the repeat and take the third draw for the second entry.
    uuidQueue.push(
      "aaaaaaaa-1111-1111-1111-111111111111",
      "aaaaaaaa-2222-2222-2222-222222222222",
      "bbbbbbbb-3333-3333-3333-333333333333",
    );
    const entries: FileEntry[] = [
      { type: "session", id: "sess-1", timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" },
      {
        type: "message",
        timestamp: "2025-01-01T00:00:01Z",
        message: { role: "user", content: "hi", timestamp: 1 },
      },
      {
        type: "message",
        timestamp: "2025-01-01T00:00:02Z",
        message: { role: "user", content: "again", timestamp: 2 },
      },
    ] as FileEntry[];

    migrateSessionEntries(entries);

    expect(entries[1]).toMatchObject({ id: "aaaaaaaa" });
    expect(entries[2]).toMatchObject({ id: "bbbbbbbb", parentId: "aaaaaaaa" });
  });

  it("should be idempotent (skip already migrated)", () => {
    const entries: FileEntry[] = [
      { type: "session", id: "sess-1", version: 2, timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" },
      {
        type: "message",
        id: "abc12345",
        parentId: null,
        timestamp: "2025-01-01T00:00:01Z",
        message: { role: "user", content: "hi", timestamp: 1 },
      },
      {
        type: "message",
        id: "def67890",
        parentId: "abc12345",
        timestamp: "2025-01-01T00:00:02Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "hello" }],
          api: "test",
          provider: "test",
          model: "test",
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
          stopReason: "stop",
          timestamp: 2,
        },
      },
    ] as FileEntry[];

    migrateSessionEntries(entries);

    // IDs should be unchanged
    expect(entries[1]).toMatchObject({ id: "abc12345" });
    expect(entries[2]).toMatchObject({ id: "def67890", parentId: "abc12345" });
  });

  it("migrates a v3 session by updating only its header", () => {
    const entries: FileEntry[] = [
      { type: "session", id: "sess-1", version: 3, timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" },
      {
        type: "message",
        id: "abc12345",
        parentId: null,
        timestamp: "2025-01-01T00:00:01Z",
        message: { role: "user", content: "hi", timestamp: 1 },
      },
    ] as FileEntry[];

    migrateSessionEntries(entries);

    expect(entries[0]).toMatchObject({ type: "session", version: 4 });
    expect(entries[1]).toMatchObject({ type: "message", id: "abc12345", parentId: null });
  });
});
