import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "../../../../packages/runtime/src/service/application/types.ts";
import {
  describeApproval,
  describeCommandApproval,
  spokenChange,
} from "../../../../apps/sypi/src/runtime/approval-details.ts";
import { commandPatterns } from "../../../../apps/sypi/src/runtime/approval-patterns.ts";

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

  it("says that a change without a preview cannot be shown or read out, though not for a read", () => {
    for (const operation of ["edit", "create", "replace", undefined] as const)
      expect(describeApproval(approval(operation, "x")).unshown).toContain(
        "cannot be shown or read out",
      );
    expect(describeApproval(approval("read", "")).unshown).toBeUndefined();
    expect(describeApproval({ ...approval("edit", "x"), preview }).unshown).toBeUndefined();
  });
});

const command = (executable: string, argv: string[]) =>
  ({
    approvalId: "c1",
    action: { executable, argv, cwd: "/work" },
  }) as unknown as PrivateRuntimeCommandApproval;

describe("describing a command approval", () => {
  it("marks a command the runtime treats as critical, and offers no grant that would skip it", () => {
    const critical = describeCommandApproval(command("rm", ["-rf", "/"]), "/work");
    expect(critical.critical).toBe("recursively deletes a system or home directory");
    expect(critical.everyCall).toBe(true);
    expect(critical.session).toBeUndefined();
    const nested = describeCommandApproval(
      command("sh", ["-c", "echo hi && git push --force"]),
      "/work",
    );
    expect(nested.critical).toBe("force-pushes git history");
  });

  it("leaves an ordinary command unmarked, with its session grant", () => {
    const plain = describeCommandApproval(command("rm", ["-rf", "build"]), "/work");
    expect(plain.critical).toBeUndefined();
    expect(plain.session).toBe(true);
    expect(describeCommandApproval(command("npm", ["test"]), "/work").critical).toBeUndefined();
  });

  it("when the runtime gives a reason no grant is possible, offers only once and keeps the reason", () => {
    const reason = "An isolated agent's commands always ask.";
    const detail = describeCommandApproval(command("npm", ["test"]), "/work", {
      patterns: [],
      unavailable: reason,
    });
    expect(detail).toMatchObject({ everyCall: true, unavailable: reason });
    expect(detail.session).toBeUndefined();
  });
});

describe("describing a command the person cannot see whole", () => {
  it("treats a command as hidden when masking the whole line changes it", () => {
    const detail = describeCommandApproval(
      command("bash", ["-c", 'eval "$1"', "password:", "rm -rf ~/work"]),
      "/work",
      { patterns: [] },
    );
    expect(detail.unavailable).toContain("hidden");
    expect(detail.session).toBeUndefined();
  });

  it("says part is hidden and offers only once or deny", () => {
    for (const flag of ["redacted", "truncated"]) {
      const shown = command("npm", ["test"]);
      const detail = describeCommandApproval(
        { ...shown, action: { ...shown.action, [flag]: true } },
        "/work",
        { patterns: [] },
      );
      expect(detail).toMatchObject({ everyCall: true });
      expect(detail.unavailable).toContain("hidden");
      expect(detail.session).toBeUndefined();
    }
  });

  it("keeps the runtime's demand for a person as the critical reason", () => {
    const detail = describeCommandApproval(
      { ...command("npm", ["test"]), personMustDecide: "cannot be read" },
      "/work",
    );
    expect(detail).toMatchObject({ everyCall: true, critical: "cannot be read" });
    expect(detail.session).toBeUndefined();
  });
});

describe("naming the program a command approval would run", () => {
  let root = "";
  const program = (...parts: string[]) => {
    const path = join(root, ...parts);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "#!/bin/sh\n");
    chmodSync(path, 0o755);
    return path;
  };
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-approval-")));
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  const line = (executable: string, argv: string[] = ["status"]) =>
    describeCommandApproval(command(executable, argv), join(root, "work")).arguments.split("\n")[0];

  it("uses the plain name only for what that name runs on PATH", () => {
    const installed = program("bin", "git");
    const planted = program("elsewhere", "git");
    vi.stubEnv("PATH", join(root, "bin"));
    expect(line(installed)).toBe("command: git status");
    expect(line(planted)).toBe(`command: ${planted} status`);
  });

  it("shows a workspace program's path even when PATH leads to it", () => {
    const committed = program("work", "tools", "git");
    vi.stubEnv("PATH", join(root, "work", "tools"));
    expect(line(committed)).toBe(`command: ${committed} status`);
  });

  it("quotes so that each argument reads as one", () => {
    const spaced = program("my tools", "git");
    vi.stubEnv("PATH", join(root, "bin"));
    expect(line(spaced, ["commit", "-m", "two words", ""])).toBe(
      `command: '${spaced}' commit -m 'two words' ''`,
    );
  });

  it("words a remembered grant with the same path and quoting", () => {
    const spaced = program("my tools", "git");
    const [exact] = commandPatterns({
      offers: [
        {
          scope: { kind: "workspace" },
          selector: {
            family: "command",
            mode: "exact",
            executable: spaced,
            cwd: { kind: "exact", path: "." },
            argv: ["two words"],
          },
        },
      ] as never,
    });
    expect(exact?.pattern.scope).toBe(`'${spaced}' 'two words', in the workspace folder`);
  });
});

const diff = (patch: string, added: number, removed: number) => ({
  patch: `--- f\n+++ f\n${patch}`,
  added,
  removed,
  truncated: false,
});

describe("saying a file change in plain lines", () => {
  it("numbers removed lines by the old file and added lines by the new one", () => {
    expect(spokenChange(diff("@@ -4,3 +4,3 @@\n keep\n-old\n+new\n keep", 1, 1))).toEqual([
      "The change adds 1 line and removes 1 line.\nRemoved, line 5: old\nAdded, line 5: new",
    ]);
  });

  it("says how much of a change the runtime cut off", () => {
    const [first] = spokenChange({ ...diff("@@ -1,0 +1,9 @@\n+a", 9, 0), truncated: true });
    expect(first).toContain("only the first 1 of 9 changed lines can be heard here");
  });
});
