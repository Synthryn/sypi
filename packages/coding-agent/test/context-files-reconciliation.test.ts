import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONTEXT_INSTRUCTION_ENTRY_TYPE,
  ContextInstructionReconciler,
  contextInstructionDetails,
  parseContextInstructionDetails,
  renderContextInstructionChanges,
  type ContextInstructionDirectoryProbe,
  type ContextInstructionFileProbe,
  type ContextInstructionIo,
  type ContextInstructionRead,
} from "../src/core/context-files.ts";
import { buildSessionContext, type CustomMessageEntry } from "../src/core/session-manager.ts";

interface FakeFile {
  content: string;
  version: string;
}

function fakeIo(
  root: string,
  files: Map<string, FakeFile>,
): {
  io: ContextInstructionIo;
  probes: string[];
  reads: string[];
} {
  const probes: string[] = [];
  const reads: string[] = [];
  const io: ContextInstructionIo = {
    realPath: (path) => (path === root ? root : undefined),
    probeFile: (path): ContextInstructionFileProbe => {
      probes.push(path);
      const file = files.get(path);
      return file === undefined
        ? { kind: "absent" }
        : { kind: "file", realPath: path, version: file.version };
    },
    readFile: (path): ContextInstructionRead => {
      reads.push(path);
      const file = files.get(path);
      return file === undefined
        ? { kind: "unavailable" }
        : { kind: "content", content: file.content };
    },
    readDirectory: (): ContextInstructionDirectoryProbe => ({ kind: "absent" }),
  };
  return { io, probes, reads };
}

describe("context instruction reconciliation", () => {
  it("probes only trusted touched scopes and skips unchanged file reads", () => {
    const root = "/workspace";
    const instructions = join(root, "src", "AGENTS.md");
    const files = new Map<string, FakeFile>([
      [instructions, { content: "src rules", version: "v1" }],
    ]);
    const fake = fakeIo(root, files);
    const reconciler = new ContextInstructionReconciler({ cwd: root, baseline: [], io: fake.io });

    expect(reconciler.reconcileTouched([join(root, "other", "file.ts")], true)).toEqual([]);
    expect(fake.probes).not.toContain(instructions);

    const added = reconciler.reconcileTouched([join(root, "src", "file.ts")], true);
    expect(added).toMatchObject([{ action: "set", path: instructions, content: "src rules" }]);
    expect(fake.reads).toEqual([instructions]);

    fake.reads.length = 0;
    expect(reconciler.reconcileTouched([join(root, "src", "next.ts")], true)).toEqual([]);
    expect(fake.reads).toEqual([]);

    fake.probes.length = 0;
    expect(reconciler.reconcileTouched([join(root, "src", "next.ts")], false)).toEqual([]);
    expect(fake.probes).toEqual([]);
  });

  it("uses the digest to suppress metadata-only changes and emits real replacements", () => {
    const root = "/workspace";
    const instructions = join(root, "src", "AGENTS.md");
    const files = new Map<string, FakeFile>([
      [instructions, { content: "src rules", version: "v1" }],
    ]);
    const fake = fakeIo(root, files);
    const reconciler = new ContextInstructionReconciler({ cwd: root, baseline: [], io: fake.io });
    reconciler.reconcileTouched([join(root, "src", "file.ts")], true);

    files.set(instructions, { content: "src rules", version: "v2" });
    expect(reconciler.reconcileTouched([join(root, "src", "file.ts")], true)).toEqual([]);

    files.set(instructions, { content: "new src rules", version: "v3" });
    const replaced = reconciler.reconcileTouched([join(root, "src", "file.ts")], true);
    expect(replaced).toMatchObject([
      { action: "replace", path: instructions, content: "new src rules" },
    ]);

    files.delete(instructions);
    expect(reconciler.reconcileTouched([join(root, "src", "file.ts")], true)).toEqual([
      { action: "remove", path: instructions, baseline: false },
    ]);
  });

  it("restores persisted version and digest state without retaining instruction prose", () => {
    const root = "/workspace";
    const instructions = join(root, "src", "AGENTS.md");
    const files = new Map<string, FakeFile>([
      [instructions, { content: "src rules", version: "v1" }],
    ]);
    const firstFake = fakeIo(root, files);
    const first = new ContextInstructionReconciler({
      cwd: root,
      baseline: [],
      io: firstFake.io,
    });
    const changes = first.reconcileTouched([join(root, "src", "file.ts")], true);
    const details = contextInstructionDetails(changes);
    expect(parseContextInstructionDetails(details)).toEqual(details);
    expect(JSON.stringify(details)).not.toContain("src rules");

    const restoredFake = fakeIo(root, files);
    const restored = new ContextInstructionReconciler({
      cwd: root,
      baseline: [],
      restored: details.changes,
      io: restoredFake.io,
    });
    expect(restored.reconcileTouched([join(root, "src", "next.ts")], true)).toEqual([]);
    expect(restoredFake.reads).toEqual([]);
  });

  it("reasserts the current baseline over a stale restored change", () => {
    const root = "/workspace";
    const instructions = join(root, "AGENTS.md");
    const files = new Map<string, FakeFile>([
      [instructions, { content: "current rules", version: "v2" }],
    ]);
    const fake = fakeIo(root, files);
    const reconciler = new ContextInstructionReconciler({
      cwd: root,
      baseline: [{ path: instructions, content: "current rules" }],
      restored: [
        {
          action: "replace",
          path: instructions,
          digest: "stale-digest",
          trimmedDigest: "stale-trimmed-digest",
          version: "v1",
          baseline: true,
        },
      ],
      io: fake.io,
    });

    expect(reconciler.takeInitialChanges()).toMatchObject([
      { action: "replace", path: instructions, content: "current rules", baseline: true },
    ]);
    expect(reconciler.takeInitialChanges()).toEqual([]);
  });

  it("reconstructs the model-visible change from a versioned session entry", () => {
    const root = "/workspace";
    const path = join(root, "src", "AGENTS.md");
    const files = new Map<string, FakeFile>([[path, { content: "src rules", version: "v1" }]]);
    const fake = fakeIo(root, files);
    const reconciler = new ContextInstructionReconciler({ cwd: root, baseline: [], io: fake.io });
    const changes = reconciler.reconcileTouched([join(root, "src", "file.ts")], true);
    const content = renderContextInstructionChanges(changes, root);
    const entry: CustomMessageEntry = {
      type: "custom_message",
      id: "instruction-change",
      parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z",
      customType: CONTEXT_INSTRUCTION_ENTRY_TYPE,
      content,
      display: false,
      details: contextInstructionDetails(changes),
    };

    expect(buildSessionContext([entry]).messages).toEqual([
      {
        role: "custom",
        customType: CONTEXT_INSTRUCTION_ENTRY_TYPE,
        content,
        display: false,
        details: contextInstructionDetails(changes),
        timestamp: Date.parse(entry.timestamp),
      },
    ]);
  });
});
