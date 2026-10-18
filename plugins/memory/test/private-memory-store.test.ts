import { createHash } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as files from "../../../packages/runtime/src/storage/private-files.ts";
import { createPrivateMemoryStore, PrivateMemoryStoreError } from "../host/private-memory-store.ts";
import { selectMemoryObservation, type ApprovedMemoryEnvelopePolicy } from "../host/state-model.ts";
import type { MemoryRecord, Rev } from "../src/protocol.ts";

const policy: ApprovedMemoryEnvelopePolicy = {
  version: 1,
  frameBytes: 65536,
  identifierBytes: 256,
  collectionEntries: 128,
  nesting: 16,
  envelope: "memory-result-v1",
};
const namespace = {
  profileId: "profile-a",
  packageOrigin: "synthetic",
  packageId: "memory",
  stateNamespace: "notes",
};
const revisions = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
] as const;
function record(id: string): MemoryRecord {
  return {
    id,
    text: `literal ${id}`,
    source: { kind: "user", label: "copied label", reference: null },
    writtenBy: {
      runId: "run",
      operationId: "operation",
      occurrenceId: "occurrence",
      packageDigest: "digest",
      generation: "generation",
    },
  };
}
function replacement(
  records: MemoryRecord[],
  revision: Rev = revisions[0],
  beforeRevision: Rev | null = null,
) {
  return {
    records,
    revision,
    lastMutation: {
      occurrenceId: "occurrence",
      actionDigest: "a".repeat(64),
      beforeRevision,
      afterRevision: revision,
    },
  };
}
function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-memory-"));
  const location = {
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
    namespace,
  };
  mkdirSync(location.workspaceDirectory, { mode: 0o700 });
  const open = (selected = namespace) =>
    createPrivateMemoryStore(files, { ...location, namespace: selected }, policy);
  const store = open();
  const digest = createHash("sha256")
    .update(JSON.stringify(Object.values(namespace)))
    .digest("hex");
  return {
    root,
    open,
    store,
    path: join(location.stateDirectory, "basic-memory", `${digest}.json`),
  };
}
function expectReason(read: () => unknown, reason: string) {
  let refusal: unknown;
  try {
    read();
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toBeInstanceOf(PrivateMemoryStoreError);
  expect(refusal).toHaveProperty("reason", reason);
}

it("SyPi memory persists write read retrieve delete export across normal reopen", () => {
  const f = fixture();
  try {
    expect(f.store.readSnapshot()).toEqual({ revision: null, records: [], lastMutation: null });
    expect(f.store.replace(null, replacement([record("a"), record("b")]))).toEqual({
      status: "published",
      revision: revisions[0],
    });
    const snapshot = f.open().readSnapshot();
    expect(snapshot.records).toEqual([record("a"), record("b")]);
    expect(
      selectMemoryObservation(
        snapshot,
        { requestId: "read", action: { kind: "read", id: "a" } },
        policy,
      ),
    ).toEqual({
      requestId: "read",
      status: "ok",
      revision: revisions[0],
      value: { kind: "read", record: record("a") },
    });
    expect(
      selectMemoryObservation(
        snapshot,
        { requestId: "retrieve", action: { kind: "retrieve", query: "literal", limit: 1 } },
        policy,
      ),
    ).toEqual({
      requestId: "retrieve",
      status: "ok",
      revision: revisions[0],
      value: { kind: "retrieved", records: [record("a")], more: true },
    });
    const page = (expectedRevision: string | null, afterId: string | null) =>
      selectMemoryObservation(
        snapshot,
        { requestId: "export", action: { kind: "export", expectedRevision, afterId, limit: 1 } },
        policy,
      );
    expect(page(null, null)).toEqual({
      requestId: "export",
      status: "ok",
      revision: revisions[0],
      value: {
        kind: "exported",
        export: {
          format: "sypi-memory-export",
          schemaVersion: 1,
          revision: revisions[0],
          records: [record("a")],
          nextAfterId: "a",
        },
      },
    });
    expect(page(revisions[0], "a")).toEqual({
      requestId: "export",
      status: "ok",
      revision: revisions[0],
      value: {
        kind: "exported",
        export: {
          format: "sypi-memory-export",
          schemaVersion: 1,
          revision: revisions[0],
          records: [record("b")],
          nextAfterId: null,
        },
      },
    });
    expect(f.open({ ...namespace, profileId: "profile-b" }).readSnapshot().records).toEqual([]);
    expect(f.store.replace(null, replacement([record("lost")], revisions[1]))).toEqual({
      status: "conflict",
      currentRevision: revisions[0],
    });
    expect(
      f.store.replace(revisions[0], replacement([record("b")], revisions[1], revisions[0])),
    ).toEqual({ status: "published", revision: revisions[1] });
    expect(f.open().readSnapshot()).toEqual(replacement([record("b")], revisions[1], revisions[0]));
    expect(f.store.replace(revisions[1], replacement([], revisions[2], revisions[1]))).toEqual({
      status: "published",
      revision: revisions[2],
    });
    expect(f.open().readSnapshot()).toEqual(replacement([], revisions[2], revisions[1]));
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("SyPi memory preserves corrupt unsafe and unsupported bytes", () => {
  const f = fixture();
  try {
    expect(f.store.replace(null, replacement([record("a")])).status).toBe("published");
    const valid = readFileSync(f.path, "utf8");
    const malformedCollection = JSON.parse(valid) as Record<string, unknown>;
    malformedCollection["records"] = {};
    const malformedCollectionText = `${JSON.stringify(malformedCollection)}\n`;
    writeFileSync(f.path, malformedCollectionText);
    expectReason(() => f.store.readSnapshot(), "corrupt");
    expect(f.store.replace(revisions[0], replacement([], revisions[1], revisions[0]))).toEqual({
      status: "failed",
      reason: "corrupt",
    });
    expect(readFileSync(f.path, "utf8")).toBe(malformedCollectionText);
    writeFileSync(f.path, valid);
    for (const [text, reason] of [
      ["{", "corrupt"],
      [valid.replace('"schemaVersion":1', '"schemaVersion":2'), "unsupported-schema"],
      ["x".repeat(1048577), "oversized"],
    ] as const) {
      writeFileSync(f.path, text, { mode: 0o600 });
      expectReason(() => f.store.readSnapshot(), reason);
      expect(f.store.replace(revisions[0], replacement([], revisions[1], revisions[0]))).toEqual({
        status: "failed",
        reason,
      });
      expect(readFileSync(f.path, "utf8")).toBe(text);
    }
    writeFileSync(f.path, valid);
    chmodSync(f.path, 0o644);
    expectReason(() => f.store.readSnapshot(), "unsafe-file");
    expect(readFileSync(f.path, "utf8")).toBe(valid);
    chmodSync(f.path, 0o600);
    linkSync(f.path, `${f.path}.linked`);
    expectReason(() => f.store.readSnapshot(), "unsafe-file");
    expect(readFileSync(f.path, "utf8")).toBe(valid);
    unlinkSync(`${f.path}.linked`);
    unlinkSync(f.path);
    writeFileSync(`${f.path}.original`, valid, { mode: 0o600 });
    symlinkSync(`${f.path}.original`, f.path);
    expectReason(() => f.store.readSnapshot(), "unsafe-file");
    expect(readFileSync(`${f.path}.original`, "utf8")).toBe(valid);
    unlinkSync(f.path);
    writeFileSync(f.path, valid, { mode: 0o600 });
    const oversizedRecord = record("\u0001".repeat(256));
    oversizedRecord.text = "\u0000".repeat(8192);
    oversizedRecord.source = {
      kind: "artifact",
      label: "\u0000".repeat(1024),
      reference: "\u0000".repeat(256),
    };
    oversizedRecord.writtenBy = {
      runId: "\u0000".repeat(256),
      operationId: "\u0000".repeat(256),
      occurrenceId: "\u0000".repeat(256),
      packageDigest: "\u0000".repeat(256),
      generation: "\u0000".repeat(256),
    };
    const oversized = JSON.parse(valid) as Record<string, unknown>;
    oversized["records"] = [oversizedRecord];
    const oversizedText = `${JSON.stringify(oversized)}\n`;
    writeFileSync(f.path, oversizedText);
    expectReason(() => f.store.readSnapshot(), "limit-exceeded");
    expect(f.store.replace(revisions[0], replacement([], revisions[1], revisions[0]))).toEqual({
      status: "failed",
      reason: "limit-exceeded",
    });
    expect(readFileSync(f.path, "utf8")).toBe(oversizedText);
    writeFileSync(f.path, valid);
    files.withPrivateFileLock(f.path, () => {
      expectReason(() => f.store.readSnapshot(), "busy");
      expect(f.store.replace(revisions[0], replacement([], revisions[1], revisions[0]))).toEqual({
        status: "busy",
      });
    });
    expect(f.open().readSnapshot().records).toEqual([record("a")]);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("SyPi memory rejects duplicate and unsupported raw encodings without repair", () => {
  const f = fixture();
  try {
    expect(f.store.replace(null, replacement([record("a")])).status).toBe("published");
    const valid = readFileSync(f.path, "utf8");
    const invalid = [
      valid.replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1'),
      valid.replace('"revision":', `"revision":"${revisions[0]}","revision":`),
      valid.replace('"text":"literal a"', '"text":"discarded","text":"literal a"'),
      valid.replace('"text":"literal a"', '"te\\u0078t":"discarded","text":"literal a"'),
      valid.slice(0, -1),
      `${valid}\n`,
      ` ${valid}`,
      valid.replace("literal a", "literal \\u0061"),
    ];
    for (const text of invalid) {
      writeFileSync(f.path, text);
      expectReason(() => f.store.readSnapshot(), "corrupt");
      expect(f.store.replace(revisions[0], replacement([], revisions[1], revisions[0]))).toEqual({
        status: "failed",
        reason: "corrupt",
      });
      expect(readFileSync(f.path, "utf8")).toBe(text);
    }
    writeFileSync(f.path, valid);
    expect(f.open().readSnapshot().records).toEqual([record("a")]);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
