import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import { prepareCommandAddresses } from "../../../../packages/runtime/src/addresses/command.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import {
  createArtifactStore,
  MAX_ARTIFACT_BYTES,
} from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import type { AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const temporary = mkdtempSync(join(tmpdir(), "out-scratch-"));
temporaryRoots.push(temporary);
const base = join(temporary, "out");
mkdirSync(base, { mode: 0o700 });
chmodSync(base, 0o700);

const runtime = createAddressRuntime({
  jobs: new JobManager(),
  artifacts: createArtifactStore(() => base),
  docsDirectory: undefined,
  inbox: new AgentInbox(),
  agents: {
    children: () => [],
    peers: () => [],
    clients: () => [],
    retarget: () => "",
    childAgents: () => false,
    stop: () => false,
    wake: async () => "refused" as const,
  },
  sessions: {
    list: () => [],
    transcript: async () => undefined,
    search: async () => ({
      hits: [],
      sessions: 0,
      byTool: {},
      byDay: {},
      byModel: {},
      byProject: {},
      truncated: false,
    }),
  },
  history: { list: async () => [], transcript: async () => undefined, own: async () => undefined },
  attachments: { list: async () => undefined },
  plugins: () => [],
});

const makeRun = (overrides: Partial<AddressRun> = {}): AddressRun =>
  ({
    sessionKey: "key-1",
    sessionId: "s1",
    runId: "run-1",
    profileId: "p",
    writes: true,
    workspaceRoot: temporary,
    workspaceReadable: false,
    settings: [],
    skills: [],
    outputs: { list: async () => [], read: async () => undefined },
    ...overrides,
  }) as unknown as AddressRun;

const shell = (word: string): CommandToolCall => ({
  kind: "command",
  callId: "c1",
  executable: "sh",
  argv: ["-c", word],
  cwd: ".",
  why: "test",
});

const folderOf = (run: AddressRun): string => {
  const probe = runtime.locate(run, "@out/probe");
  if (probe === undefined) throw new Error("no folder");
  return dirname(probe);
};
const oversize = (file: string) => {
  writeFileSync(file, "");
  truncateSync(file, MAX_ARTIFACT_BYTES + 1);
};

describe("@out as a scratch folder", () => {
  const run = makeRun({ sessionKey: "nested" });

  it("writes nested files, lists folders as links and edits against the read revision", async () => {
    await runtime.write(run, "@out/notes/day1/log.md", "one\ntwo\nthree\n", "create");
    await runtime.write(run, "@out/top.txt", "top", "create");
    expect(await runtime.read(run, "@out/notes/day1/log.md:2-3")).toBe("two\nthree");
    const root = await runtime.read(run, "@out");
    expect(root).toContain("@out/notes/");
    expect(root).toContain("@out/top.txt");
    expect(root).not.toContain("log.md");
    expect(await runtime.read(run, "@out/notes")).toContain("@out/notes/day1/");
    expect(await runtime.read(run, "@out/notes/day1")).toContain("@out/notes/day1/log.md");
    await expect(runtime.write(run, "@out/top.txt", "again", "create")).rejects.toThrow(/exists/u);

    const current = await runtime.editable(run, "@out/notes/day1/log.md");
    expect(current?.text).toBe("one\ntwo\nthree\n");
    await runtime.write(run, "@out/notes/day1/log.md", "one\n2\nthree\n", "replace");
    expect(await runtime.read(run, "@out/notes/day1/log.md")).toBe("one\n2\nthree\n");
    await expect(runtime.write(run, "@out/notes", "x", "replace")).rejects.toThrow(/folder/u);
  });

  it("searches a glob across folders and a container with every file", async () => {
    const own = makeRun({ sessionKey: "glob" });
    await runtime.write(own, "@out/notes/day1/log.md", "one", "create");
    await runtime.write(own, "@out/docs/a.md", "needle a", "create");
    await runtime.write(own, "@out/docs/deep/b.md", "needle b", "create");
    await runtime.write(own, "@out/c.md", "needle c", "create");
    const names = async (token: string) =>
      (await runtime.entries(own, token))?.entries.map((entry) => entry.address).sort();
    expect(await names("@out/**/*.md")).toEqual([
      "@out/c.md",
      "@out/docs/a.md",
      "@out/docs/deep/b.md",
      "@out/notes/day1/log.md",
    ]);
    expect(await names("@out/*.md")).toEqual(["@out/c.md"]);
    expect(await names("@out/docs/*.md")).toEqual(["@out/docs/a.md"]);
  });

  it("gives a command the real file, and a redirect makes its folders", () => {
    const prepared = prepareCommandAddresses(
      { runtime, run },
      shell("echo hello > @out/made/by/shell.txt"),
    );
    expect(prepared?.tier).toBe("write");
    execFileSync("sh", [...(prepared?.call.argv ?? [])]);
    expect(readFileSync(join(folderOf(run), "made", "by", "shell.txt"), "utf8")).toBe("hello\n");
    const reader = prepareCommandAddresses({ runtime, run }, shell("cat @out/made/by/shell.txt"));
    expect(reader?.tier).toBe("read");
    expect(execFileSync("sh", [...(reader?.call.argv ?? [])], { encoding: "utf8" })).toBe(
      "hello\n",
    );
  });
});

describe("@out stays inside the session's folder", () => {
  const run = makeRun({ sessionKey: "escape" });
  const outside = join(temporary, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");

  it("refuses .. and links that lead out, while the in-tree file reads", async () => {
    await runtime.write(run, "@out/safe/ok.txt", "fine", "create");
    const folder = folderOf(run);
    symlinkSync(outside, join(folder, "door"));
    symlinkSync(join(outside, "secret.txt"), join(folder, "safe", "peek.txt"));
    expect(await runtime.read(run, "@out/safe/ok.txt")).toBe("fine");
    await expect(runtime.read(run, "@out/%2e%2e/outside/secret.txt")).rejects.toThrow(
      /nothing saved/u,
    );
    await expect(runtime.write(run, "@out/%2e%2e/outside/new.txt", "x", "create")).rejects.toThrow(
      /letters, digits/u,
    );
    await expect(runtime.read(run, "@out/door/secret.txt")).rejects.toThrow(/link/u);
    await expect(runtime.read(run, "@out/safe/peek.txt")).rejects.toThrow(/link/u);
    await expect(runtime.write(run, "@out/door/new.txt", "x", "create")).rejects.toThrow(/link/u);
    await expect(runtime.write(run, "@out/safe/peek.txt", "x", "replace")).rejects.toThrow(
      /link|plain file/u,
    );
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
    const listed = await runtime.read(run, "@out");
    expect(listed).toContain("safe/");
    expect(listed).not.toContain("door");
    expect(await runtime.read(run, "@out/safe")).not.toContain("peek");
  });

  it("is invisible to another session", async () => {
    const own = makeRun({ sessionKey: "owner" });
    await runtime.write(own, "@out/safe/ok.txt", "fine", "create");
    const other = makeRun({ sessionKey: "someone-else" });
    await expect(runtime.read(other, "@out/safe/ok.txt")).rejects.toThrow(/nothing saved/u);
    expect(await runtime.read(other, "@out")).not.toContain("safe");
    await runtime.write(other, "@out/safe/ok.txt", "theirs", "create");
    expect(await runtime.read(own, "@out/safe/ok.txt")).toBe("fine");
  });
});

describe("@out limits", () => {
  it("refuses a write over the per-file limit and accepts one at it", async () => {
    const run = makeRun({ sessionKey: "per-file" });
    await runtime.write(run, "@out/big.txt", "x".repeat(MAX_ARTIFACT_BYTES), "create");
    await expect(
      runtime.write(run, "@out/bigger.txt", "x".repeat(MAX_ARTIFACT_BYTES + 1), "create"),
    ).rejects.toThrow(/at most/u);
  });

  it("refuses a new file once the session holds its size limit, but still shrinks one", async () => {
    const run = makeRun({ sessionKey: "total" });
    await runtime.write(run, "@out/f0.bin", "seed", "create");
    const folder = folderOf(run);
    for (let index = 0; index < 16; index += 1) {
      const file = join(folder, `f${index}.bin`);
      writeFileSync(file, "");
      truncateSync(file, MAX_ARTIFACT_BYTES);
    }
    await expect(runtime.write(run, "@out/more.txt", "x", "create")).rejects.toThrow(/holds/u);
    await expect(runtime.write(run, "@out/f3.bin", "x".repeat(2), "replace")).resolves.toContain(
      "wrote 2 bytes",
    );
    await expect(runtime.write(run, "@out/more.txt", "x", "create")).resolves.toContain("wrote");
  });

  it("refuses a new file past the file count, but replaces an existing one", async () => {
    const run = makeRun({ sessionKey: "count" });
    await runtime.write(run, "@out/d/first.txt", "1", "create");
    const folder = join(folderOf(run), "d");
    for (let index = 0; index < 4095; index += 1) writeFileSync(join(folder, `n${index}`), "");
    await expect(runtime.write(run, "@out/d/extra.txt", "x", "create")).rejects.toThrow(
      /4096 files/u,
    );
    await expect(runtime.write(run, "@out/d/first.txt", "2", "replace")).resolves.toContain(
      "wrote",
    );
  });

  it("removes a command redirect that pushes the session past its size limit, keeps one under it", () => {
    const redirect = (run: AddressRun, name: string, bytes: number) => {
      const prepared = prepareCommandAddresses({ runtime, run }, shell(`echo > @out/${name}`));
      const target = runtime.locate(run, `@out/${name}`);
      if (prepared === undefined || target === undefined) throw new Error("not prepared");
      writeFileSync(target, "");
      truncateSync(target, bytes);
      return prepared.finish();
    };
    const full = makeRun({ sessionKey: "redirect-full" });
    mkdirSync(folderOf(full), { recursive: true });
    for (let index = 0; index < 16; index += 1) {
      const file = join(folderOf(full), `f${index}.bin`);
      writeFileSync(file, "");
      truncateSync(file, MAX_ARTIFACT_BYTES);
    }
    expect(redirect(full, "over.bin", 1)).toMatch(/over\.bin was removed: .*holds/u);
    expect(existsSync(join(folderOf(full), "over.bin"))).toBe(false);

    const room = makeRun({ sessionKey: "redirect-room" });
    for (let index = 0; index < 15; index += 1) {
      const file = join(folderOf(room), `f${index}.bin`);
      writeFileSync(file, "");
      truncateSync(file, MAX_ARTIFACT_BYTES);
    }
    expect(redirect(room, "fits.bin", MAX_ARTIFACT_BYTES)).toBeUndefined();
    expect(existsSync(join(folderOf(room), "fits.bin"))).toBe(true);
  });

  it("removes only the redirect target on overflow, never a file the command only read", () => {
    const run = makeRun({ sessionKey: "bare-vs-redirect" });
    mkdirSync(folderOf(run), { recursive: true });
    for (let index = 0; index < 16; index += 1) {
      const file = join(folderOf(run), `f${index}.bin`);
      writeFileSync(file, "");
      truncateSync(file, MAX_ARTIFACT_BYTES);
    }
    const prepared = prepareCommandAddresses(
      { runtime, run },
      shell("cat @out/f0.bin > @out/over.bin"),
    );
    writeFileSync(join(folderOf(run), "over.bin"), "x");
    expect(prepared?.finish()).toMatch(/over\.bin was removed/u);
    expect(existsSync(join(folderOf(run), "f0.bin"))).toBe(true);
    expect(existsSync(join(folderOf(run), "over.bin"))).toBe(false);
  });

  it("never removes through a folder swapped for a link after prepare, still removes in the folder", () => {
    const run = makeRun({ sessionKey: "swap" });
    const outside = join(temporary, "swap-outside");
    mkdirSync(outside);
    const prepared = prepareCommandAddresses({ runtime, run }, shell("echo > @out/sub/x.bin"));
    const sub = join(folderOf(run), "sub");
    rmSync(sub, { recursive: true });
    symlinkSync(outside, sub);
    oversize(join(outside, "x.bin"));
    expect(prepared?.finish()).toMatch(/left in place/u);
    expect(existsSync(join(outside, "x.bin"))).toBe(true);

    const control = makeRun({ sessionKey: "swap-control" });
    const plain = prepareCommandAddresses(
      { runtime, run: control },
      shell("echo > @out/sub/x.bin"),
    );
    oversize(join(folderOf(control), "sub", "x.bin"));
    expect(plain?.finish()).toMatch(/x\.bin is limited/u);
    expect(existsSync(join(folderOf(control), "sub", "x.bin"))).toBe(false);
  });
});

describe("@out saved results", () => {
  const run = makeRun({
    sessionKey: "logs",
    outputs: {
      list: async () => [],
      read: async () => undefined,
      logs: async () => [{ n: 1, callId: "call_a" }],
      log: async (n: number) => (n === 1 ? "alpha\nbeta\ngamma\ndelta" : undefined),
    },
  });

  it("pages <n>.log, keeps it out of scratch writes, and allows the name in a folder", async () => {
    expect(await runtime.read(run, "@out/1.log:2-3")).toBe("beta\ngamma");
    expect(await runtime.read(run, "@out")).toContain("@out/1.log");
    await expect(runtime.write(run, "@out/1.log", "x", "create")).rejects.toThrow(/saved tool/u);
    await runtime.write(run, "@out/sub/1.log", "mine", "create");
    expect(await runtime.read(run, "@out/sub/1.log")).toBe("mine");
    expect(await runtime.read(run, "@out/1.log:1")).toBe("alpha");
  });
});
