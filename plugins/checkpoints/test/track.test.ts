import { Context } from "../src/context.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hooks } from "../src/hooks.ts";
import { sandbox, settings } from "./helpers.ts";

const boxes: ReturnType<typeof sandbox>[] = [];
const make = (files: Record<string, string> = {}) => {
  const box = sandbox(files);
  boxes.push(box);
  return box;
};
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const turns = (box: ReturnType<typeof sandbox>) => box.checkpoints.turns("session");

describe("recording", () => {
  it("keeps a file's first bytes of a turn and groups files per turn", () => {
    const box = make({ "a.txt": "one\n", "b.txt": "bee\n" });
    box.agentWrites("run-1", "a.txt", "two\n");
    box.agentWrites("run-1", "a.txt", "three\n");
    box.agentWrites("run-1", "b.txt", "bee two\n");
    box.agentWrites("run-2", "a.txt", "four\n");
    box.settle();
    expect(turns(box).map((turn) => [turn.n, turn.files.map((file) => file.path)])).toEqual([
      [1, ["a.txt", "b.txt"]],
      [2, ["a.txt"]],
    ]);
    const [first, second] = turns(box);
    const text = (id: string | null | undefined) =>
      box.checkpoints.store.get(id as string)?.toString();
    expect(text(first?.files[0]?.before)).toBe("one\n");
    expect(text(first?.files[0]?.after)).toBe("three\n");
    expect(text(second?.files[0]?.before)).toBe("three\n");
  });

  it("records a created file as absent before and a deleted one as absent after", () => {
    const box = make({ "gone.txt": "bye\n" });
    box.agentWrites("run-1", "new.txt", "hello\n");
    box.agentDeletes("run-1", "gone.txt");
    box.settle();
    const [turn] = turns(box);
    expect(
      turn?.files.map((file) => [file.path, file.before === null, file.after === null]),
    ).toEqual([
      ["new.txt", true, false],
      ["gone.txt", false, true],
    ]);
  });

  it("drops an edit that left the file as it was", () => {
    const box = make({ "a.txt": "same\n" });
    box.agentWrites("run-1", "a.txt", "same\n");
    box.settle();
    expect(turns(box)).toEqual([]);
  });

  it("does not read the result while the same batch may still be running", () => {
    const box = make({ "a.txt": "one\n" });
    box.checkpoints.record("session", { id: "r", label: "" }, "a.txt", "batch", settings());
    box.checkpoints.settle("session", settings(), "batch");
    expect(turns(box)[0]?.files[0]?.pending).toBe("batch");
    box.put("a.txt", "two\n");
    box.checkpoints.settle("session", settings());
    expect(turns(box)[0]?.files[0]?.pending).toBeUndefined();
  });

  it("refuses paths that leave the workspace", () => {
    const box = make();
    box.checkpoints.record("session", { id: "r", label: "" }, "../escape.txt", "b", settings());
    box.checkpoints.record("session", { id: "r", label: "" }, "/etc/hosts", "b", settings());
    expect(turns(box)).toEqual([]);
  });
});

describe("caps", () => {
  it("does not keep a file above maxFileBytes, and says so", () => {
    const box = make({ "big.txt": "x".repeat(2048), "small.txt": "ok\n" });
    const config = settings({ maxFileBytes: 1024 });
    box.agentWrites("r", "big.txt", "y".repeat(2048), config);
    box.agentWrites("r", "small.txt", "changed\n", config);
    box.settle(config);
    const [big, small] = turns(box)[0]?.files ?? [];
    expect([big?.skipped, big?.before, small?.skipped]).toEqual([
      "too-large",
      undefined,
      undefined,
    ]);
  });

  it("keeps the same file once the cap is raised", () => {
    const box = make({ "big.txt": "x".repeat(2048) });
    const config = settings({ maxFileBytes: 4096 });
    box.agentWrites("r", "big.txt", "y".repeat(2048), config);
    box.settle(config);
    expect(turns(box)[0]?.files[0]?.skipped).toBeUndefined();
  });

  it("keeps the newest maxTurns turns", () => {
    const box = make({ "a.txt": "0" });
    const config = settings({ maxTurns: 2 });
    for (const run of ["1", "2", "3", "4"]) {
      box.agentWrites(`run-${run}`, "a.txt", run, config);
      box.settle(config);
    }
    expect(turns(box).map((turn) => turn.n)).toEqual([3, 4]);
  });

  it("drops the oldest turns above maxTotalBytes and deletes their snapshots", () => {
    const box = make({ "a.txt": "a".repeat(600 * 1024) });
    const config = settings({ maxTotalBytes: 1024 * 1024 });
    for (const run of ["1", "2", "3"]) {
      box.agentWrites(`run-${run}`, "a.txt", run.repeat(600 * 1024), config);
      box.settle(config);
    }
    expect(turns(box).map((turn) => turn.n)).toEqual([3]);
    expect(box.checkpoints.store.bytes("session")).toBeLessThanOrEqual(1200 * 1024);
  });

  it("drops turns older than maxAgeDays", () => {
    const box = make({ "a.txt": "0" });
    const config = settings({ maxAgeDays: 1 });
    box.agentWrites("old", "a.txt", "1", config);
    box.settle(config);
    box.checkpoints.prune("session", config, Date.now() + 2 * 86_400_000);
    expect(turns(box)).toEqual([]);
  });
});

const input = (phase: string, extra: Record<string, unknown>) =>
  ({
    phase,
    scope: { sessionId: "session", runId: "run-1" },
    run: { kind: "root" },
    ...extra,
  }) as never;

describe("hooks", () => {
  const edit = (path: string, batchId = "batch-1") =>
    input("tool.before_effect", {
      batchId,
      tool: { kind: "edit", callId: "c", path, expectedRevision: "r", replacement: "x" },
    });

  it("snapshots edits and writes, ignores other tools, and settles on the next request", async () => {
    const box = make({ "a.txt": "one\n" });
    const hooks = new Hooks(
      box.checkpoints,
      new Context(box.checkpoints.store.directory),
      async () => settings(),
    );
    const read = input("tool.before_effect", {
      batchId: "b0",
      tool: { kind: "read", callId: "c0", path: "a.txt", range: null },
    });
    expect(await hooks.handle("occ", read)).toEqual({ status: "unchanged" });
    expect(turns(box)).toEqual([]);
    await hooks.handle("occ", edit("a.txt"));
    box.put("a.txt", "two\n");
    await hooks.handle("occ", input("model.before_request", { requestId: "q", instructions: [] }));
    expect(turns(box)[0]?.files[0]?.after).toBeTypeOf("string");
  });

  it("labels a turn with the prompt, unless rememberPrompts is off", async () => {
    const labelled = async (rememberPrompts: boolean) => {
      const box = make({ "a.txt": "one\n" });
      const hooks = new Hooks(
        box.checkpoints,
        new Context(box.checkpoints.store.directory),
        async () => settings({ rememberPrompts }),
      );
      await hooks.handle(
        "occ",
        input("message.before_request", {
          messages: [{ id: "m", role: "user", text: "fix   the\nbug" }],
        }),
      );
      await hooks.handle("occ", edit("a.txt"));
      return turns(box)[0]?.label;
    };
    expect(await labelled(true)).toBe("fix the bug");
    expect(await labelled(false)).toBe("");
  });

  it("does nothing while disabled", async () => {
    const box = make({ "a.txt": "one\n" });
    const hooks = new Hooks(
      box.checkpoints,
      new Context(box.checkpoints.store.directory),
      async () => settings({ enabled: false }),
    );
    await hooks.handle("occ", edit("a.txt"));
    expect(turns(box)).toEqual([]);
  });

  it("refuses an edit it cannot checkpoint, and lets other calls and requests through", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const box = make({ "a.txt": "one\n" });
      const hooks = new Hooks(
        box.checkpoints,
        new Context(box.checkpoints.store.directory),
        async () => {
          throw new Error("no config");
        },
      );
      expect(await hooks.handle("occ", edit("a.txt"))).toMatchObject({
        status: "refused",
        reason: "policy",
        message: expect.stringContaining(
          "Checkpoints could not read its settings (Error: no config)",
        ),
      });
      const read = input("tool.before_effect", {
        batchId: "b0",
        tool: { kind: "read", callId: "c0", path: "a.txt", range: null },
      });
      expect(await hooks.handle("occ", read)).toEqual({ status: "unchanged" });
    } finally {
      stderr.mockRestore();
    }
  });
});
