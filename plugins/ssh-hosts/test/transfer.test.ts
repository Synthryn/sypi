import { describe, expect, it } from "vitest";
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

interface Fakes {
  fake: TransferDeps;
  scp: string[][];
}
/** Fakes for the three things a transfer touches; records every scp argv. */
function deps(
  over: { remote?: RunResult; local?: Record<string, { kind: "file" | "dir"; size: number }> } = {},
): Fakes {
  const scp: string[][] = [];
  const fake: TransferDeps = {
    ssh: async () => over.remote ?? ok("", 1),
    scp: async (argv) => (scp.push(argv), ok()),
    stat: (path) => over.local?.[path],
  };
  return { fake, scp };
}
const web = host("web", { port: 2222 });
const run = (direction: "upload" | "download", args: object, d: Fakes, over = {}) =>
  transfer(direction, args as never, web, settings(over), "", d.fake);

describe("scpArgs", () => {
  it("names the far side as destination:path after `--`, in transfer order", () => {
    const up = scpArgs(web, settings(), "upload", "/tmp/a", "/srv/a");
    expect(up.slice(-3)).toEqual(["--", "/tmp/a", "web:/srv/a"]);
    expect(up).toEqual(expect.arrayContaining(["BatchMode=yes", "ClearAllForwardings=yes", "-P"]));
    expect(up[up.indexOf("-P") + 1]).toBe("2222");
    expect(scpArgs(web, settings(), "download", "/tmp/a", "/srv/a").slice(-3)).toEqual([
      "--",
      "web:/srv/a",
      "/tmp/a",
    ]);
  });
});

describe("transfer rules", () => {
  it("uploads a file that is there, to a free remote path", async () => {
    const d = deps({ local: { "/tmp/a": { kind: "file", size: 5 } } });
    const out = await run("upload", { localPath: "/tmp/a", remotePath: "/srv/a" }, d);
    expect(out).toMatchObject({ bytes: 5, result: { exitCode: 0 } });
    expect(d.scp).toHaveLength(1);
    expect(d.scp[0]?.slice(-2)).toEqual(["/tmp/a", "web:/srv/a"]);
  });

  it("refuses an existing remote file unless overwrite is confirmed, then allows it", async () => {
    const d = deps({ remote: ok("", 0), local: { "/tmp/a": { kind: "file", size: 5 } } });
    const args = { localPath: "/tmp/a", remotePath: "/srv/a" };
    expect((await run("upload", args, d)).refusal).toMatch(/confirmOverwrite/u);
    expect(d.scp).toHaveLength(0);
    // Truthy strings are not confirmation: only `true` is.
    expect((await run("upload", { ...args, confirmOverwrite: "yes" }, d)).refusal).toBeDefined();
    expect((await run("upload", { ...args, confirmOverwrite: true }, d)).result).toBeDefined();
    expect(d.scp).toHaveLength(1);
  });

  it("refuses `..` unless traversal is confirmed, then allows it", async () => {
    const d = deps({ local: { "/tmp/a": { kind: "file", size: 5 } } });
    const args = { localPath: "/tmp/a", remotePath: "/srv/../etc/a" };
    expect((await run("upload", args, d)).refusal).toMatch(/confirmTraversal/u);
    expect((await run("upload", { ...args, confirmTraversal: true }, d)).result).toBeDefined();
    const local = { localPath: "/tmp/../a", remotePath: "/srv/a" };
    expect((await run("upload", local, d)).refusal).toMatch(/confirmTraversal/u);
    expect(d.scp).toHaveLength(1);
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

  it("downloads within the cap into a free local path; refuses an existing one unless confirmed", async () => {
    const local = { "/tmp": { kind: "dir" as const, size: 0 } };
    const d = deps({ remote: ok("12\n"), local });
    const args = { localPath: "/tmp/b", remotePath: "/srv/b" };
    expect(await run("download", args, d)).toMatchObject({ bytes: 12 });
    expect(d.scp[0]?.slice(-2)).toEqual(["web:/srv/b", "/tmp/b"]);

    const there = deps({
      remote: ok("12\n"),
      local: { ...local, "/tmp/b": { kind: "file", size: 1 } },
    });
    expect((await run("download", args, there)).refusal).toMatch(/confirmOverwrite/u);
    expect(there.scp).toHaveLength(0);
    expect(
      (await run("download", { ...args, confirmOverwrite: true }, there)).result,
    ).toBeDefined();

    expect(
      (await run("download", args, deps({ remote: ok("99999999\n"), local }), { maxTransferMb: 1 }))
        .refusal,
    ).toMatch(/cap/u);
    expect(
      (await run("download", args, deps({ remote: ok("", 66), local }))).refusal,
    ).toBeDefined();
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
