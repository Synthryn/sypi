import { describe, expect, it } from "vitest";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "../../../../packages/runtime/src/service/application/types.ts";
import {
  describeApproval,
  describeCommandApproval,
} from "../../../../apps/sypi/src/runtime/approval-details.ts";

const approval = (operation: PrivateRuntimeApproval["operation"], replacement: string) =>
  ({
    approvalId: "a1",
    path: "allowed/notes.txt",
    resourcePath: "/work/allowed/notes.txt",
    operation,
    replacement,
  }) as unknown as PrivateRuntimeApproval;

describe("describing a file approval", () => {
  it("states the replacement size for a change, not for a read", () => {
    expect(describeApproval(approval("replace", "after")).arguments).toContain(
      "replacement: 5 characters",
    );
    const read = describeApproval(approval("read", "")).arguments;
    expect(read).toContain("path: allowed/notes.txt");
    expect(read).not.toContain("root:");
    expect(read).not.toContain("requested by");
    expect(read).not.toContain("replacement");
  });
});

const preview = {
  patch: "--- greet.ts\n+++ greet.ts\n@@ -1,0 +1,1 @@\n+x",
  added: 1,
  removed: 0,
  truncated: false,
};

describe("describing a file edit with its change", () => {
  it("passes on the change the runtime worked out, without reading the file itself", () => {
    const edit = {
      approvalId: "a1",
      path: "greet.ts",
      resourcePath: "/nowhere/greet.ts",
      expectedRevision: "sha256:0",
      operation: "edit",
      replacement: "x\n",
      preview,
    } as unknown as PrivateRuntimeApproval;
    expect(describeApproval(edit).diff).toEqual(preview);
  });

  it("has no diff when the runtime sent none", () => {
    const edit = {
      approvalId: "a1",
      path: "greet.ts",
      resourcePath: "/nowhere/greet.ts",
      operation: "edit",
      replacement: "x\n",
    } as unknown as PrivateRuntimeApproval;
    expect(describeApproval(edit).diff).toBeUndefined();
  });
});

const command = (executable: string, argv: string[]) =>
  ({
    approvalId: "c1",
    action: { executable, argv, cwd: "/work" },
  }) as unknown as PrivateRuntimeCommandApproval;

describe("describing a command approval", () => {
  it("marks a command the runtime treats as critical, and offers no grant that would skip it", () => {
    const critical = describeCommandApproval(command("rm", ["-rf", "/"]));
    expect(critical.critical).toBe("recursively deletes a system or home directory");
    expect(critical.everyCall).toBe(true);
    expect(critical.session).toBeUndefined();
    const nested = describeCommandApproval(command("sh", ["-c", "echo hi && git push --force"]));
    expect(nested.critical).toBe("force-pushes git history");
  });

  it("leaves an ordinary command unmarked, with its session grant", () => {
    const plain = describeCommandApproval(command("rm", ["-rf", "build"]));
    expect(plain.critical).toBeUndefined();
    expect(plain.session).toBe(true);
    expect(describeCommandApproval(command("npm", ["test"])).critical).toBeUndefined();
  });

  it("when the runtime gives a reason no grant is possible, offers only once and keeps the reason", () => {
    const reason = "An isolated agent's commands always ask.";
    const detail = describeCommandApproval(command("npm", ["test"]), {
      patterns: [],
      unavailable: reason,
    });
    expect(detail).toMatchObject({ everyCall: true, unavailable: reason });
    expect(detail.session).toBeUndefined();
  });
});
