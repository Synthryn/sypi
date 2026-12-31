import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import {
  approvalPreview,
  changePreview,
  channelSummary,
  PREVIEW_MAX_LINES,
  type ApprovalPreview,
} from "../../../../packages/runtime/src/service/approval-preview.ts";

const sha = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

describe("working out the change of a write", () => {
  it("counts only the lines that differ and keeps the unchanged ones around them as context", () => {
    const diff = changePreview("a.ts", "one\ntwo\nthree\nfour\n", "one\ntwo\nTHREE\nfour\n");
    expect(diff).toEqual({
      patch: "--- a.ts\n+++ a.ts\n@@ -1,4 +1,4 @@\n one\n two\n-three\n+THREE\n four",
      added: 1,
      removed: 1,
      truncated: false,
    });
  });

  it("finds nothing to show when the text is the same", () => {
    expect(changePreview("a.ts", "same\n", "same\n")).toBeUndefined();
  });

  it("cuts a very long change at the line bound yet counts all of it", () => {
    const many = `${Array.from({ length: PREVIEW_MAX_LINES + 500 }, (_, i) => `l${i}`).join("\n")}\n`;
    const diff = changePreview("big.ts", "", many);
    expect(diff).toMatchObject({ added: PREVIEW_MAX_LINES + 500, removed: 0, truncated: true });
    expect(diff?.patch.split("\n")).toHaveLength(3 + PREVIEW_MAX_LINES);
  });
});

const preview = (
  resourcePath: string,
  expectedRevision: string,
  replacement: string,
  operation = "edit",
  redactor = new Redactor(),
): ApprovalPreview | undefined =>
  approvalPreview(
    {},
    operation,
    { path: "greet.ts", resourcePath, expectedRevision, replacement },
    redactor,
  );

describe("the preview an approval carries", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const onDisk = (content: string) => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), "approval-preview-"));
    dirs.push(dir);
    writeFileSync(join(dir, "greet.ts"), content);
    return join(dir, "greet.ts");
  };

  it("is the replacement against the file as it is now", () => {
    const text = "export const a = 1;\n";
    const shown = preview(onDisk(text), sha(text), `${text}export const b = 2;\n`);
    expect(shown).toMatchObject({ added: 1, removed: 0, truncated: false });
    expect(shown?.patch).toContain("+export const b = 2;");
    expect(shown?.patch).toContain("--- greet.ts");
  });

  it("masks a neighbouring plain value of a secret file, and only masks what shows", () => {
    const text = "A=plainone\nB=plaintwo\nC=plainthree\n";
    const target = {
      path: ".env",
      resourcePath: onDisk(text),
      expectedRevision: sha(text),
      replacement: "A=plainone\nB=changed\nC=plainthree\n",
    };
    const shown = approvalPreview({}, "edit", target, new Redactor({ mask: "<m>" }));
    expect(shown?.patch.split("\n").slice(3)).toEqual([
      " A=<m>(8-chars)",
      "-B=<m>(8-chars)",
      "+B=<m>(7-chars)",
      " C=<m>(10-chars)",
    ]);
    expect(JSON.stringify(shown)).not.toMatch(/plain|changed/u);
  });

  it("says when the change removes most of the file, and not when it keeps half", () => {
    const text = "a\nb\nc\nd\n";
    expect(preview(onDisk(text), sha(text), "c\n")?.shrinks).toEqual({ from: 4, to: 1 });
    expect(preview(onDisk(text), sha(text), "a\nb\n")?.shrinks).toBeUndefined();
  });

  it("is absent when the file is no longer the revision the request was made against", () => {
    expect(preview(onDisk("a\n"), sha("other\n"), "b\n")).toBeUndefined();
  });

  it("shows a file that does not exist yet as all new lines", () => {
    const missing = join(realpathSync(tmpdir()), "approval-preview-missing", "x.ts");
    expect(preview(missing, "target-absent", "export {};\n", "create")).toMatchObject({
      added: 1,
      removed: 0,
    });
  });

  it("is absent for a read", () => {
    const text = "a\n";
    expect(preview(onDisk(text), sha(text), "b\n", "read")).toBeUndefined();
  });

  it("masks a secret in the shown lines, kept and removed alike", () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const text = `const keep = 1;\nconst token = '${secret}';\n`;
    const shown = preview(
      onDisk(text),
      sha(text),
      text.replace(secret, `${secret.slice(0, -1)}X`),
      "edit",
      new Redactor({ mask: "<hidden>" }),
    );
    expect(shown?.patch).toContain("<hidden>");
    expect(shown?.patch).not.toContain("ghp_");
  });

  it("is worked out once per request, so the one shown is the one answered", () => {
    const key = {};
    const path = onDisk("a\n");
    const target = { path: "greet.ts", resourcePath: path, expectedRevision: sha("a\n") };
    const first = approvalPreview(key, "edit", { ...target, replacement: "b\n" }, new Redactor());
    writeFileSync(path, "changed underneath\n");
    expect(approvalPreview(key, "edit", { ...target, replacement: "b\n" }, new Redactor())).toBe(
      first,
    );
  });
});

describe("the words a channel offers an approval with", () => {
  it("have hidden characters written out", () => {
    expect(channelSummary("read a\u200B.ts", new Redactor())).toEqual({
      summary: "read a\u27E8U+200B\u27E9.ts",
      partial: false,
    });
  });

  it("are partial when a secret in them is hidden", () => {
    const token = `ghp_${"a1b2c3d4e5".repeat(4)}`;
    const { summary, partial } = channelSummary(`Run curl ${token} in .`, new Redactor());
    expect(partial).toBe(true);
    expect(summary).not.toContain(token);
  });
});
