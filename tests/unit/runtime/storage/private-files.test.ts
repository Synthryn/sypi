import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  listPrivateJsonFiles,
  openPrivateSubdirectory,
  readPrivateJson,
  readPrivateUtf8,
  withPrivateFileLock,
  writePrivateJsonAtomic,
  PrivateFileBusyError,
  lockOwnerState,
} from "../../../../packages/runtime/src/storage/private-files.ts";

function createPrivateDirectory(): { root: string; path: string } {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-files-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  return {
    root,
    path: openPrivateSubdirectory(stateDirectory, workspaceDirectory, "memory"),
  };
}

function caseInsensitiveTmp(): boolean {
  const probe = mkdtempSync(join(realpathSync(tmpdir()), "sypi-Case-"));
  try {
    return existsSync(probe.replace("sypi-Case-", "sypi-case-"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

it("refuses a state directory inside the workspace and opens one beside it", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-files-"));
  try {
    const workspace = join(root, "workspace");
    mkdirSync(join(workspace, "home"), { recursive: true, mode: 0o700 });
    mkdirSync(join(root, "state"), { mode: 0o700 });
    expect(() => openPrivateSubdirectory(join(workspace, "home"), workspace, "auth")).toThrow(
      "because that folder holds its own data",
    );
    expect(openPrivateSubdirectory(join(root, "state"), workspace, "auth")).toBe(
      join(root, "state", "auth"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The macOS default disk opens one folder under any letter case.
it.skipIf(!caseInsensitiveTmp())(
  "refuses a state directory inside the workspace under another spelling, creating nothing",
  () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-files-"));
    try {
      const workspace = join(root, "Workspace");
      mkdirSync(join(workspace, "home"), { recursive: true, mode: 0o700 });
      const respelled = join(root, "workspace", "home");
      expect(() => openPrivateSubdirectory(respelled, workspace, "auth")).toThrow(
        "because that folder holds its own data",
      );
      expect(() => openPrivateSubdirectory(join(respelled, "new"), workspace, "auth")).toThrow(
        "because that folder holds its own data",
      );
      expect(readdirSync(join(workspace, "home"))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("signals publication only after the complete private JSON is visible", () => {
  const { root, path } = createPrivateDirectory();
  const file = join(path, "published.json");
  const published = vi.fn<() => void>(() => {
    expect(readPrivateJson(file, 1024)).toEqual({ selected: true });
  });
  try {
    expect(() => writePrivateJsonAtomic(file, { selected: true }, 1, published)).toThrow(
      RangeError,
    );
    expect(published).not.toHaveBeenCalled();
    expect(readPrivateJson(file, 1024)).toBeUndefined();
    writePrivateJsonAtomic(file, { selected: true }, 1024, published);
    expect(published).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("SyPi private UTF8 preserves raw bytes and legacy JSON acceptance", () => {
  const { root, path } = createPrivateDirectory();
  try {
    const file = join(path, "memory.json");
    const raw = Buffer.from(' { "z": 1, "a": "é" }', "utf8");
    writeFileSync(file, raw, { mode: 0o600 });

    expect(readPrivateUtf8(file, raw.length)).toBe(raw.toString("utf8"));
    expect(readPrivateJson(file, raw.length)).toEqual({ z: 1, a: "é" });
    expect(readFileSync(file)).toEqual(raw);
    expect(readPrivateUtf8(join(path, "missing.json"), 64)).toBeUndefined();
    expect(readPrivateJson(join(path, "missing.json"), 64)).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("SyPi private UTF8 refuses invalid unsafe and oversized files", () => {
  const { root, path } = createPrivateDirectory();
  try {
    const invalid = join(path, "invalid.json");
    const invalidBytes = Buffer.from([0xff]);
    writeFileSync(invalid, invalidBytes, { mode: 0o600 });
    expect(() => readPrivateUtf8(invalid, 1)).toThrow("private state is not valid UTF-8");
    expect(readFileSync(invalid)).toEqual(invalidBytes);

    const oversized = join(path, "oversized.json");
    const oversizedBytes = Buffer.from("ab");
    writeFileSync(oversized, oversizedBytes, { mode: 0o600 });
    expect(() => readPrivateUtf8(oversized, 1)).toThrow(RangeError);
    expect(readFileSync(oversized)).toEqual(oversizedBytes);

    const target = join(path, "target.json");
    const link = join(path, "link.json");
    const linkedBytes = Buffer.from("{}");
    writeFileSync(target, linkedBytes, { mode: 0o600 });
    symlinkSync(target, link);
    expect(() => readPrivateUtf8(link, 2)).toThrow(Error);
    expect(readFileSync(target)).toEqual(linkedBytes);
    expect(readFileSync(link)).toEqual(linkedBytes);

    const hardlinkTarget = join(path, "hardlink-target.json");
    const hardlink = join(path, "hardlink.json");
    const hardlinkBytes = Buffer.from('{"linked":true}');
    writeFileSync(hardlinkTarget, hardlinkBytes, { mode: 0o600 });
    linkSync(hardlinkTarget, hardlink);
    expect(() => readPrivateUtf8(hardlink, hardlinkBytes.length)).toThrow(TypeError);
    expect(readFileSync(hardlinkTarget)).toEqual(hardlinkBytes);
    expect(readFileSync(hardlink)).toEqual(hardlinkBytes);

    const wrongMode = join(path, "wrong-mode.json");
    const wrongModeBytes = Buffer.from('{"private":true}');
    writeFileSync(wrongMode, wrongModeBytes, { mode: 0o600 });
    chmodSync(wrongMode, 0o644);
    expect(() => readPrivateUtf8(wrongMode, wrongModeBytes.length)).toThrow(
      "private state file must be owner-owned regular mode 0600",
    );
    expect(readFileSync(wrongMode)).toEqual(wrongModeBytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("private JSON refuses FIFO state without blocking regular reads", () => {
  const { root, path } = createPrivateDirectory();
  try {
    const regular = join(path, "regular.json");
    const fifo = join(path, "fifo.json");
    writeFileSync(regular, '{"revision":1}\n', { mode: 0o600 });
    const fixture = spawnSync("/usr/bin/mkfifo", ["-m", "600", fifo], {
      maxBuffer: 16 * 1024,
      encoding: "utf8",
    });
    expect(fixture.error).toBeUndefined();
    expect(fixture.signal).toBeNull();
    expect(fixture.status, fixture.stderr).toBe(0);
    const reader = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "--eval",
        `
import assert from "node:assert/strict";
import { readPrivateJson } from ${JSON.stringify(new URL("../../../../packages/runtime/src/storage/private-files.ts", import.meta.url).href)};
const regular = ${JSON.stringify(regular)};
const fifo = ${JSON.stringify(fifo)};
assert.deepEqual(readPrivateJson(regular, 1024), { revision: 1 });
assert.throws(() => readPrivateJson(fifo, 1024), {
  name: "TypeError",
  message: \`private state file must be owner-owned regular mode 0600: \${fifo}\`,
});
assert.deepEqual(readPrivateJson(regular, 1024), { revision: 1 });
process.stdout.write("private FIFO refused\\n");
`,
      ],
      { maxBuffer: 16 * 1024, encoding: "utf8" },
    );
    expect(reader.error).toBeUndefined();
    expect(reader.signal).toBeNull();
    expect(reader.status, reader.stderr).toBe(0);
    expect(reader.stdout).toBe("private FIFO refused\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("reconciles a dead publisher lock without replaying publication and refuses live owners", () => {
  const { root, path } = createPrivateDirectory();
  const file = join(path, "published.json");
  const lock = `${file}.lock`;
  try {
    const child = spawnSync(process.execPath, ["--eval", ""]);
    expect(child.status).toBe(0);
    expect(() => process.kill(child.pid, 0)).toThrow(/ESRCH/u);
    writePrivateJsonAtomic(file, { committed: true }, 1024);
    const original = readFileSync(file);
    writeFileSync(lock, JSON.stringify({ pid: child.pid, token: "a".repeat(32) }), { mode: 0o600 });
    expect(withPrivateFileLock(file, () => readPrivateJson(file, 1024))).toEqual({
      committed: true,
    });
    expect(readFileSync(file)).toEqual(original);
    withPrivateFileLock(file, () => {
      expect(() =>
        withPrivateFileLock(file, () => {
          throw new Error("must not run");
        }),
      ).toThrow(PrivateFileBusyError);
    });
    writeFileSync(lock, "legacy-or-incomplete-owner", { mode: 0o600 });
    expect(() => withPrivateFileLock(file, () => undefined)).toThrow(PrivateFileBusyError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("releases a lock whose folder was removed while held, and still refuses other release failures", () => {
  const { root, path } = createPrivateDirectory();
  try {
    expect(
      withPrivateFileLock(join(path, "notes.json"), () => rmSync(path, { recursive: true })),
    ).toBe(undefined);
    // Any failure besides a missing lock is still reported: a lock folder turned group-readable.
    const { root: other, path: open } = createPrivateDirectory();
    try {
      expect(() =>
        withPrivateFileLock(join(open, "notes.json"), () => chmodSync(open, 0o755)),
      ).toThrow("must be owner-owned and mode 0700");
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("listing refuses every unsafe entry without reading it", () => {
  const unsafe: [string, (path: string, directory: string) => void, RegExp][] = [
    [
      "link.json",
      (path, directory) => {
        writeFileSync(join(directory, "target.json"), "{}", { mode: 0o600 });
        symlinkSync(join(directory, "target.json"), path);
      },
      /cannot contain symlinks/u,
    ],
    ["wide.json", (path) => writeFileSync(path, "{}", { mode: 0o644 }), /mode 0600/u],
    [
      "hardlink.json",
      (path, directory) => {
        writeFileSync(join(directory, "first.json"), "{}", { mode: 0o600 });
        linkSync(join(directory, "first.json"), path);
      },
      /mode 0600/u,
    ],
    ["wide.json.lock", (path) => writeFileSync(path, "", { mode: 0o644 }), /mode 0600/u],
    ["notes.txt", (path) => writeFileSync(path, "", { mode: 0o600 }), /unsupported entry/u],
    ["nested", (path) => mkdirSync(path, { mode: 0o700 }), /unsupported entry/u],
  ];
  for (const [name, plant, refusal] of unsafe) {
    const { root, path } = createPrivateDirectory();
    try {
      writeFileSync(join(path, "safe.json"), "{}", { mode: 0o600 });
      expect(listPrivateJsonFiles(path)).toEqual([join(path, "safe.json")]);
      plant(join(path, name), path);
      expect(() => listPrivateJsonFiles(path), name).toThrow(refusal);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it("a file swapped after listing is refused when read, never followed", () => {
  const { root, path } = createPrivateDirectory();
  try {
    const secret = join(root, "secret.json");
    writeFileSync(secret, '{"secret":true}', { mode: 0o600 });
    const listed = join(path, "view.json");
    const swaps: [string, () => void, RegExp][] = [
      ["symlink", () => symlinkSync(secret, listed), /ELOOP/],
      ["hardlink", () => linkSync(secret, listed), /mode 0600/],
      ["wrong mode", () => writeFileSync(listed, '{"wide":true}', { mode: 0o644 }), /mode 0600/],
    ];
    for (const [swap, replace, refusal] of swaps) {
      rmSync(listed, { force: true });
      writeFileSync(listed, "{}", { mode: 0o600 });
      expect(listPrivateJsonFiles(path)).toEqual([listed]);
      rmSync(listed);
      replace();
      expect(() => readPrivateUtf8(listed, 1024), swap).toThrow(refusal);
    }
    expect(readFileSync(secret, "utf8")).toBe('{"secret":true}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const deadPid = (): number => {
  const child = spawnSync(process.execPath, ["--eval", ""]);
  expect(child.status).toBe(0);
  return child.pid;
};
const owner = (pid: number, digit: string): string =>
  JSON.stringify({ pid, token: digit.repeat(32) });

it("takes over an empty lock left by a process that died before writing it", () => {
  const { root, path } = createPrivateDirectory();
  const file = join(path, "notes.json");
  try {
    writeFileSync(`${file}.lock`, "", { mode: 0o600 });
    expect(withPrivateFileLock(file, () => "ran")).toBe("ran");
    expect(readdirSync(path)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("takes over a cleanup guard left by a dead process, and never one that is held", () => {
  const { root, path } = createPrivateDirectory();
  const file = join(path, "notes.json");
  const lock = `${file}.lock`;
  const guard = `${lock}.reap-${"a".repeat(32)}`;
  try {
    const gone = deadPid();
    writeFileSync(lock, owner(gone, "a"), { mode: 0o600 });
    writeFileSync(guard, owner(process.pid, "b"), { mode: 0o600 });
    expect(() => withPrivateFileLock(file, () => undefined)).toThrow(PrivateFileBusyError);
    expect(readFileSync(lock, "utf8")).toBe(owner(gone, "a"));

    for (const leftover of [owner(gone, "b"), ""]) {
      writeFileSync(lock, owner(gone, "a"), { mode: 0o600 });
      writeFileSync(guard, leftover, { mode: 0o600 });
      expect(withPrivateFileLock(file, () => "ran")).toBe("ran");
      expect(readdirSync(path)).toEqual([]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("honours a live holder whose lock still has its publishing name, and takes it once dead", () => {
  const { root, path } = createPrivateDirectory();
  const file = join(path, "notes.json");
  const lock = `${file}.lock`;
  const temporary = `${lock}.tmp-${"c".repeat(24)}`;
  try {
    writeFileSync(temporary, owner(process.pid, "a"), { mode: 0o600 });
    linkSync(temporary, lock);
    expect(listPrivateJsonFiles(path)).toEqual([]);
    expect(() => withPrivateFileLock(file, () => undefined)).toThrow(PrivateFileBusyError);
    writeFileSync(lock, owner(deadPid(), "a"));
    expect(withPrivateFileLock(file, () => "ran")).toBe("ran");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("knows a reused process id by its kernel start", () => {
  // The recorded wall-clock time is nonsense on purpose: a clock step must not matter.
  expect(lockOwnerState(process.ppid, 1, "not the start of this process")).toBe("dead");
});
