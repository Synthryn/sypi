import { describe, expect, it } from "vitest";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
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
    expect(read).not.toContain("replacement");
  });
});
