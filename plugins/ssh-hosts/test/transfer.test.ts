import { describe, expect, it, vi } from "vitest";
import { scpArgs, type RunResult } from "../src/ssh.ts";
import { transfer, transferResult, type TransferDeps } from "../src/transfer.ts";
import { host, settings } from "./helpers.ts";

const ok = (stdout = "", exitCode: number | null = 0): RunResult => ({
  exitCode,
  signal: null,
  stdout,
  stderr: "",
  truncated: false,
  stderrTruncated: false,
  timedOut: false,
  durationMs: 1,
});

type Local = Record<string, { kind: "file" | "dir"; size: number }>;
interface Fakes {
  fake: TransferDeps;
  scp: string[][];
  asked: string[];
  local: Local;
}
/**
 * Fakes for what a transfer touches: a virtual local disk, the user's dialog answer, and every scp
 * argv recorded. A download's scp creates its temp file with `arrives` bytes.
 */
function deps(
  over: {
    remote?: RunResult;
    local?: Local;
    yes?: boolean;
    arrives?: number;
    roots?: string[];
    links?: Record<string, string>;
  } = {},
): Fakes {
  const scp: string[][] = [];
  const asked: string[] = [];
  const local: Local = { ...over.local };
  const fake: TransferDeps = {
    ssh: async () => over.remote ?? ok("", 1),
    scp: async (argv) => {
      scp.push(argv);
      const second = argv.at(-1) as string;
      if (second.startsWith("/") && over.arrives !== undefined)
        local[second] = { kind: "file", size: over.arrives };
      return ok();
    },
    stat: (path) => local[path],
    realpath: (path) => over.links?.[path],
    roots: over.roots ?? ["/"],
    rename: (from, to) => {
      local[to] = local[from] as never;
      Reflect.deleteProperty(local, from);
    },
    remove: (path) => void Reflect.deleteProperty(local, path),
    confirm: async (title) => (asked.push(title), over.yes === true),
  };
  return { fake, scp, asked, local };
}
const web = host("web", { port: 2222 });
const run = (direction: "upload" | "download", args: object, d: Fakes, over = {}) =>
  transfer(direction, args as never, web, settings(over), "", d.fake);
const names = (d: Fakes) => Object.keys(d.local).sort();

describe("scpArgs", () => {
  it("names the far side as destination:path after `--`, in transfer order, over SFTP", () => {
    const up = scpArgs(web, settings(), "upload", "/tmp/a", "/srv/a");
    expect(up.slice(-3)).toEqual(["--", "/tmp/a", "web:/srv/a"]);
    expect(up).toEqual(
      expect.arrayContaining(["BatchMode=yes", "ClearAllForwardings=yes", "-P", "-s"]),
    );
    expect(up.indexOf("-s")).toBeLessThan(up.indexOf("--"));
    expect(up[up.indexOf("-P") + 1]).toBe("2222");
    expect(scpArgs(web, settings(), "download", "/tmp/a", "/srv/a").slice(-3)).toEqual([
      "--",
      "web:/srv/a",
      "/tmp/a",
    ]);
  });

  it("brackets an IPv6 destination, with or without a user, and leaves names alone", () => {
    const far = (destination: string) =>
      scpArgs({ ...web, destination }, settings(), "upload", "/tmp/a", "/srv/a").at(-1);
    expect(far("fe80::1")).toBe("[fe80::1]:/srv/a");
    expect(far("root@2001:db8::7")).toBe("root@[2001:db8::7]:/srv/a");
    expect(far("[::1]")).toBe("[::1]:/srv/a");
    expect(far("me@example.org")).toBe("me@example.org:/srv/a");
  });
});

describe("transfer rules", () => {
  const file = { "/tmp/a": { kind: "file" as const, size: 5 } };

  it("uploads a file that is there, to a free remote path, without asking", async () => {
    const d = deps({ local: file });
    const out = await run("upload", { localPath: "/tmp/a", remotePath: "/srv/a" }, d);
    expect(out).toMatchObject({ bytes: 5, result: { exitCode: 0 } });
    expect(d.scp).toHaveLength(1);
    expect(d.scp[0]?.slice(-2)).toEqual(["/tmp/a", "web:/srv/a"]);
    expect(d.asked).toEqual([]);
  });

  it("refuses remote paths with shell, glob, space or control characters; a plain path goes", async () => {
    const d = deps({ local: file });
    for (const remotePath of [
      "/srv/$(id)",
      "/srv/a;rm x",
      "/srv/a b",
      "/srv/*",
      "/srv/a`id`",
      "/srv/[a]",
      "/srv/a\u0007",
      "/srv/a|b",
    ])
      expect((await run("upload", { localPath: "/tmp/a", remotePath }, d)).refusal).toMatch(
        /must not contain/u,
      );
    expect(d.scp).toHaveLength(0);
    for (const remotePath of ["/srv/plain-file_1.txt", "~/notes/a.b", "~"])
      expect((await run("upload", { localPath: "/tmp/a", remotePath }, d)).result).toBeDefined();
    expect(d.scp).toHaveLength(3);
  });

  it("replaces an existing remote file only when the user confirms in the dialog", async () => {
    const args = { localPath: "/tmp/a", remotePath: "/srv/a" };
    const no = deps({ remote: ok("", 0), local: file });
    expect((await run("upload", args, no)).refusal).toMatch(/did not allow/u);
    expect(no.asked).toHaveLength(1);
    expect(no.scp).toHaveLength(0);
    // A flag from the model cannot stand in for the user's answer.
    expect((await run("upload", { ...args, confirmOverwrite: true }, no)).refusal).toBeDefined();
    const yes = deps({ remote: ok("", 0), local: file, yes: true });
    expect((await run("upload", args, yes)).result).toBeDefined();
    expect(yes.scp).toHaveLength(1);
  });

  it("asks before `..` in either path and goes on only when the user allows it", async () => {
    const remote = { localPath: "/tmp/a", remotePath: "/srv/../etc/a" };
    const no = deps({ local: file });
    expect((await run("upload", remote, no)).refusal).toMatch(/did not allow/u);
    expect(
      (await run("upload", { localPath: "/tmp/../a", remotePath: "/srv/a" }, no)).refusal,
    ).toMatch(/did not allow/u);
    expect(no.scp).toHaveLength(0);
    const yes = deps({ local: file, yes: true });
    expect((await run("upload", remote, yes)).result).toBeDefined();
    expect(yes.scp).toHaveLength(1);
  });

  it("refuses a relative local path, a missing source and a file over the size cap", async () => {
    const d = deps({ local: { "/tmp/big": { kind: "file", size: 2 * 1024 * 1024 } } });
    expect((await run("upload", { localPath: "a", remotePath: "/x" }, d)).refusal).toMatch(
      /absolute/u,
    );
    expect((await run("upload", { localPath: "/tmp/none", remotePath: "/x" }, d)).refusal).toMatch(
      /Not a regular/u,
    );
    const big = { localPath: "/tmp/big", remotePath: "/x" };
    expect((await run("upload", big, d, { maxTransferMb: 1 })).refusal).toMatch(/cap/u);
    expect((await run("upload", big, d, { maxTransferMb: 2 })).result).toBeDefined();
  });

  it("downloads through a temp file beside the target and renames it into place", async () => {
    const dir = { "/tmp": { kind: "dir" as const, size: 0 } };
    const d = deps({ remote: ok("12\n"), local: dir, arrives: 12 });
    const args = { localPath: "/tmp/b", remotePath: "/srv/b" };
    expect(await run("download", args, d)).toMatchObject({ bytes: 12 });
    const temp = d.scp[0]?.at(-1) as string;
    expect(d.scp[0]?.at(-2)).toBe("web:/srv/b");
    expect(temp).toMatch(/^\/tmp\/b\..+\.part$/u);
    expect(names(d)).toEqual(["/tmp", "/tmp/b"]);
  });

  it("leaves no target when more bytes arrive than the cap, whatever the remote reported", async () => {
    const dir = { "/tmp": { kind: "dir" as const, size: 0 } };
    const args = { localPath: "/tmp/b", remotePath: "/srv/b" };
    const over = deps({ remote: ok("12\n"), local: dir, arrives: 3 * 1024 * 1024 });
    expect((await run("download", args, over, { maxTransferMb: 1 })).refusal).toMatch(/cap/u);
    expect(names(over)).toEqual(["/tmp"]);
    const inCap = deps({ remote: ok("12\n"), local: dir, arrives: 3 * 1024 * 1024 });
    expect(await run("download", args, inCap, { maxTransferMb: 4 })).toMatchObject({
      bytes: 3 * 1024 * 1024,
    });
    expect(names(inCap)).toEqual(["/tmp", "/tmp/b"]);
    // Declared too large up front: nothing is fetched at all.
    const declared = deps({ remote: ok("99999999\n"), local: dir });
    expect((await run("download", args, declared, { maxTransferMb: 1 })).refusal).toMatch(/cap/u);
    expect(declared.scp).toHaveLength(0);
    expect(
      (await run("download", args, deps({ remote: ok("", 66), local: dir }))).refusal,
    ).toBeDefined();
  });

  it("kills scp while it keeps writing past the cap and leaves no .part or target", async () => {
    const dir = { "/tmp": { kind: "dir" as const, size: 0 } };
    const args = { localPath: "/tmp/b", remotePath: "/srv/b" };
    const d = deps({ remote: ok("12\n"), local: dir });
    // A remote that lied about its size: the watch looks once under the cap and once past it.
    const stopped: boolean[] = [];
    d.fake.scp = async (argv, stop) => {
      const temp = argv.at(-1) as string;
      for (const size of [512 * 1024, 2 * 1024 * 1024]) {
        d.local[temp] = { kind: "file", size };
        await vi.advanceTimersToNextTimerAsync();
        stopped.push((stop as AbortSignal).aborted);
      }
      return ok("", stop?.aborted ? null : 0);
    };
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const outcome = await run("download", args, d, { maxTransferMb: 1 });
      expect(outcome.refusal).toMatch(/cap of 1048576 bytes/u);
    } finally {
      vi.useRealTimers();
    }
    // Killed by the watch while scp still ran, not by the size check after it.
    expect(stopped).toEqual([false, true]);
    expect(names(d)).toEqual(["/tmp"]);
  });

  it("replaces an existing local file only when the user confirms, keeping the old one until then", async () => {
    const local = {
      "/tmp": { kind: "dir" as const, size: 0 },
      "/tmp/b": { kind: "file" as const, size: 1 },
    };
    const args = { localPath: "/tmp/b", remotePath: "/srv/b" };
    const no = deps({ remote: ok("12\n"), local, arrives: 12 });
    expect((await run("download", args, no)).refusal).toMatch(/did not allow/u);
    expect(no.scp).toHaveLength(0);
    expect(no.local["/tmp/b"]?.size).toBe(1);
    const yes = deps({ remote: ok("12\n"), local, arrives: 12, yes: true });
    expect(await run("download", args, yes)).toMatchObject({ bytes: 12 });
    expect(yes.local["/tmp/b"]?.size).toBe(12);
    expect(names(yes)).toEqual(["/tmp", "/tmp/b"]);
  });

  it("reports scp failure as a result, not a refusal", () => {
    const outcome = { result: { ...ok("", 1), stderr: "boom" }, bytes: 5 };
    expect(transferResult({ localPath: "/a", remotePath: "/b" }, web, outcome)).toMatchObject({
      refused: false,
      bytes: 0,
      exitCode: 1,
      stderr: "boom",
    });
  });
});

describe("local paths that need the user's yes", () => {
  const file = { kind: "file" as const, size: 1 };
  const upload = async (localPath: string, over: Parameters<typeof deps>[0] = {}) => {
    const d = deps({ roots: ["/work"], local: { [localPath]: file }, ...over });
    const outcome = await transfer(
      "upload",
      { localPath, remotePath: "/srv/a" },
      web,
      settings({}),
      "/home/u",
      d.fake,
    );
    return { asked: d.asked.length, sent: d.scp.length, refusal: outcome.refusal };
  };

  it("moves a workspace file without a question", async () => {
    expect(await upload("/work/a")).toMatchObject({ asked: 0, sent: 1 });
  });

  it.each([
    ["a key under a home dot-folder", "/home/u/.ssh/id_ed25519", {}],
    [
      "a hidden folder inside a workspace that is the home",
      "/home/u/.aws/c",
      { roots: ["/home/u"] },
    ],
    ["a file outside the workspace", "/etc/passwd", {}],
    ["a sibling that shares the workspace prefix", "/workshop/a", {}],
    ["a link in the workspace to a key", "/work/key", { links: { "/work/key": "/home/u/.ssh/k" } }],
    ["a linked folder on the way out", "/work/d/new", { links: { "/work/d": "/etc" } }],
  ])("asks before %s", async (_name, path, over) => {
    expect(await upload(path, over)).toMatchObject({ asked: 1, sent: 0 });
  });
});
