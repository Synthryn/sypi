import { describe, expect, it } from "vitest";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application/types.ts";
import { describeApproval } from "./connect-shared.ts";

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
    expect(read).toContain("root: /work\n");
    expect(read).not.toContain("replacement");
  });
});

describe("describing which root a file approval is under", () => {
  it("names an added directory, and says nothing when the path is not a suffix of the file", () => {
    const added = {
      approvalId: "a2",
      path: "src/lib.ts",
      resourcePath: "/other/repo/src/lib.ts",
      operation: "edit",
      replacement: "x",
    } as unknown as PrivateRuntimeApproval;
    expect(describeApproval(added).arguments).toContain("root: /other/repo\n");
    const redacted = { ...added, path: "[redacted]" } as unknown as PrivateRuntimeApproval;
    expect(describeApproval(redacted).arguments).not.toContain("root:");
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
