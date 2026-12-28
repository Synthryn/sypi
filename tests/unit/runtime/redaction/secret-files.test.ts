import { describe, expect, it } from "vitest";
import { changePreview } from "../../../../packages/runtime/src/service/approval-preview.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import {
  DEFAULT_SECRET_FILES,
  isSecretFile,
} from "../../../../packages/runtime/src/redaction/secret-files.ts";

const BEFORE = "# settings\nHOST=db.internal\nNEIGHBOUR=plainvalue42\nMODE=dev\nexport PORT=5432\n";
const AFTER = BEFORE.replace("MODE=dev", "MODE=prod");

describe("which files are secret files", () => {
  it.each([
    [".env", [".env*"], true],
    ["app/.env.local", [".env*"], true],
    ["prod.env", ["*.env"], true],
    ["src/environment.ts", [".env*"], false],
    ["deploy/keys/a.txt", ["deploy/keys/**"], true],
    ["other/a.txt", ["deploy/keys/**"], false],
    ["a.txt", [], false],
  ])("%s against %j is %s", (path, globs, expected) => {
    expect(isSecretFile(path, globs)).toBe(expected);
  });
});

describe("masking a secret file", () => {
  const redactor = new Redactor({ mask: "<m>" });

  it("keeps keys and comments and masks each value, even a plain one", () => {
    expect(redactor.file("display", ".env", BEFORE)).toBe(
      "# settings\nHOST=<m>\nNEIGHBOUR=<m>\nMODE=<m>\nexport PORT=<m>\n",
    );
  });

  it("masks a line that is no assignment whole", () => {
    expect(redactor.file("display", ".env", "KEY=\nabcDEF123\n")).toBe("KEY=\n<m>\n");
  });

  it("leaves another file to the secret patterns only", () => {
    expect(redactor.file("display", "a.ts", "NEIGHBOUR=plainvalue42\n")).toBe(
      "NEIGHBOUR=plainvalue42\n",
    );
  });

  it("masks the context lines of a diff and keeps its markers", () => {
    const diff = changePreview(".env", BEFORE, AFTER)?.patch ?? "";
    const masked = redactor.patch("display", ".env", diff);
    expect(masked).toContain("--- .env");
    expect(masked).toContain("-MODE=<m>");
    expect(masked).toContain("+MODE=<m>");
    expect(masked).toContain(" NEIGHBOUR=<m>");
    expect(masked).not.toMatch(/plainvalue42|db\.internal|prod|5432/u);
  });

  it("follows configured globs and the switch of the surface", () => {
    redactor.configure({ secretFiles: ["*.ini"] });
    expect(redactor.file("display", "a.ini", "A=1\n")).toBe("A=<m>\n");
    expect(redactor.file("display", ".env", "A=1\n")).toBe("A=1\n");
    redactor.configure({ surfaces: { display: false } });
    expect(redactor.file("display", "a.ini", "A=1\n")).toBe("A=1\n");
  });
});

describe("the default secret files", () => {
  it.each([
    "/home/u/.netrc",
    "_netrc",
    ".npmrc",
    "pkg/.npmrc",
    "/home/u/.pypirc",
    "/home/u/.docker/config.json",
    ".kube/config",
    "app/.env",
  ])("%s is one", (path) => {
    expect(isSecretFile(path, DEFAULT_SECRET_FILES)).toBe(true);
  });

  it.each(["config", "docker/config.json", "src/.docker/daemon.json", ".git/config", "npmrc.md"])(
    "%s is not",
    (path) => {
      expect(isSecretFile(path, DEFAULT_SECRET_FILES)).toBe(false);
    },
  );
});
