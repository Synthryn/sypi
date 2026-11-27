import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

const edit = (file: { resourcePath: string; revision: string }, replacement: string) =>
  ({
    approvalId: "a1",
    path: "greet.ts",
    resourcePath: file.resourcePath,
    expectedRevision: file.revision,
    operation: "edit",
    replacement,
  }) as unknown as PrivateRuntimeApproval;

describe("describing a file edit with its change", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const onDisk = (content: string) => {
    const dir = mkdtempSync(join("/private/tmp", "approval-diff-"));
    dirs.push(dir);
    writeFileSync(join(dir, "greet.ts"), content);
    return {
      resourcePath: join(dir, "greet.ts"),
      revision: `sha256:${createHash("sha256").update(content).digest("hex")}`,
    };
  };
  it("computes the diff of a whole-file replacement against the file as it is", () => {
    const file = onDisk("export const a = 1;\n");
    const { diff } = describeApproval(edit(file, "export const a = 1;\nexport const b = 2;\n"));
    expect(diff).toMatchObject({ added: 1, removed: 0 });
    expect(diff?.patch).toContain("+export const b = 2;");
    expect(diff?.patch).toContain("--- greet.ts");
  });

  it("shows no diff when the file is no longer the revision the request was made against", () => {
    const file = onDisk("export const a = 1;\n");
    expect(
      describeApproval(edit({ ...file, revision: `sha256:${"0".repeat(64)}` }, "x\n")).diff,
    ).toBeUndefined();
  });

  it("shows a file that does not exist yet as all new lines", () => {
    const file = onDisk("");
    rmSync(file.resourcePath);
    const created = { ...edit(file, "export {};\n"), operation: "create" };
    expect(describeApproval(created as PrivateRuntimeApproval).diff).toMatchObject({
      added: 1,
      removed: 0,
    });
  });
});
