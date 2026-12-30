import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { execRemote, lsRemote, readRemote, runSsh, sshArgs } from "../src/ssh.ts";
import { fakeSsh, host, scratch, settings } from "./helpers.ts";

const root = scratch("runner");
const fake = fakeSsh(join(root, "bin"));
const config = settings({ sshPath: fake.path, multiplexing: false });
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const args = (configPath: string, given = "") =>
  sshArgs(host("box"), settings({ configPath, multiplexing: false }), "true", given).slice(0, 4);

const run = (remote: { text: string }, options: Partial<Parameters<typeof runSsh>[3]> = {}) =>
  runSsh(host("box"), config, remote.text, { timeoutMs: 10000, outputBytes: 16000, ...options });

describe("command line", () => {
  it("is non-interactive, bounded, never forwards, and puts the destination after --", async () => {
    await run(execRemote({ command: "true" }));
    await runSsh(
      host("pi", { source: "added", destination: "me@10.0.0.2", port: 2222 }),
      config,
      "true",
      {
        timeoutMs: 5000,
        outputBytes: 100,
      },
    );
    const [plain, added] = fake.calls().slice(-2);
    expect(plain).toEqual([
      "-F",
      "/dev/null",
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "PermitLocalCommand=no",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "ClearAllForwardings=yes",
      "--",
      "box",
      "true",
    ]);
    expect(added?.slice(added.indexOf("-p"))).toEqual(["-p", "2222", "--", "me@10.0.0.2", "true"]);
  });

  it("shares connections through a private config that lets the user's own Control options win", () => {
    const user = join(root, "user-config");
    writeFileSync(user, "Host *\n  ControlPath none\n");
    const file = sshArgs(host("box"), settings({ configPath: user }), "true")[1] ?? "";
    expect(statSync(dirname(file)).mode & 0o077).toBe(0);
    expect(statSync(file).mode & 0o077).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text.indexOf(`Include "${user}"`)).toBe(0);
    expect(text).toMatch(/ControlMaster auto[\s\S]*ControlPersist 60/u);
    const bare = sshArgs(host("box"), settings(), "true")[1] ?? "";
    expect(readFileSync(bare, "utf8")).not.toContain("Include");
    expect(sshArgs(host("box"), settings({ multiplexing: false }), "true")[1]).toBe("/dev/null");
  });

  it("reads the config the panel lists: alternate path, default under the home, else nothing", () => {
    const home = join(root, "ssh-home");
    mkdirSync(join(home, ".ssh"), { recursive: true });
    expect(args("/alt/config", home)).toEqual([
      "-F",
      "/alt/config",
      "-o",
      `UserKnownHostsFile=${join(home, ".ssh", "known_hosts")}`,
    ]);
    expect(args("", home)[1]).toBe("/dev/null");
    writeFileSync(join(home, ".ssh", "config"), "Host a\n");
    expect(args("", home)[1]).toBe(join(home, ".ssh", "config"));
    expect(args("/alt/config")).toEqual(["-F", "/alt/config", "-T", "-o"]);
  });

  it("passes argv through hostile characters without shell interpretation", async () => {
    const hostile = ["printf", "%s|", "it's $HOME; echo pwned", "a b", "`id`", "*"];
    const result = await run(execRemote({ argv: hostile }));
    expect(result.stdout).toBe("it's $HOME; echo pwned|a b|`id`|*|");
    expect(result.exitCode).toBe(0);
  });

  it("changes directory before the command and quotes the directory", async () => {
    const dir = join(root, "has space's");
    mkdirSync(dir);
    const result = await run(execRemote({ command: "pwd", cwd: dir }));
    expect(result.stdout.trim()).toBe(dir);
  });

  it("requires exactly one of command or argv", () => {
    expect(() => execRemote({})).toThrow("exactly one");
    expect(() => execRemote({ command: "a", argv: ["a"] })).toThrow("exactly one");
  });
});

describe("results", () => {
  it("reports exit code, stderr and duration, and an unreachable host as 255", async () => {
    const failed = await run(execRemote({ command: "echo out; echo err >&2; exit 7" }));
    expect(failed).toMatchObject({
      exitCode: 7,
      stdout: "out\n",
      stderr: "err\n",
      timedOut: false,
    });
    expect(failed.durationMs).toBeGreaterThanOrEqual(0);
    const down = await runSsh(host("down"), config, "true", { timeoutMs: 5000, outputBytes: 100 });
    expect(down.exitCode).toBe(255);
    expect(down.stderr).toContain("Connection refused");
  });

  it("adds the sandbox's note to ssh's own failure, not to the remote command's", async () => {
    vi.stubEnv("SYPI_PLUGIN_SANDBOX_NOTE", "held by the sandbox");
    const down = await runSsh(host("down"), config, "true", { timeoutMs: 5000, outputBytes: 100 });
    expect(down.stderr).toMatch(/Connection refused[^]*held by the sandbox/u);
    const failed = await run(execRemote({ command: "echo err >&2; exit 7" }));
    expect(failed.stderr).toBe("err\n");
  });

  it("caps output while reading and flags truncation", async () => {
    const result = await run(execRemote({ command: "yes abcdefghij | head -c 500000" }), {
      outputBytes: 1000,
    });
    expect(result.stdout).toHaveLength(1000);
    expect(result.truncated).toBe(true);
    const small = await run(execRemote({ command: "echo hi" }), { outputBytes: 1000 });
    expect(small.truncated).toBe(false);
  });

  it("kills a command that outlives its timeout", async () => {
    const result = await run(execRemote({ command: "sleep 30" }), { timeoutMs: 300 });
    expect(result).toMatchObject({ timedOut: true, exitCode: null, signal: "SIGTERM" });
  });

  it("stops on abort", async () => {
    const controller = new AbortController();
    const pending = run(execRemote({ command: "sleep 30" }), { signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    expect((await pending).signal).toBe("SIGTERM");
  });

  it("settles when ssh exits even if a lingering multiplexer holds the pipes", async () => {
    const lingering = fakeSsh(join(root, "linger"));
    const holder = join(root, "linger.pid");
    // The pipe holder outlasts the test: only settling on ssh's own exit can answer in time.
    writeFileSync(
      lingering.path,
      `#!/bin/sh\nsleep 30 &\necho $! > '${holder}'\necho done\nexit 0\n`,
    );
    chmodSync(lingering.path, 0o755);
    const result = await runSsh(host("box"), settings({ sshPath: lingering.path }), "true", {
      timeoutMs: 60_000,
      outputBytes: 100,
    });
    expect(result.stdout).toBe("done\n");
    expect(result.timedOut).toBe(false);
    process.kill(Number(readFileSync(holder, "utf8")), "SIGKILL");
  });

  it("explains a missing ssh binary", async () => {
    await expect(
      runSsh(host("box"), settings({ sshPath: join(root, "nope") }), "true", {
        timeoutMs: 1000,
        outputBytes: 10,
      }),
    ).rejects.toThrow("Cannot run");
  });
});

describe("remote files", () => {
  const file = join(root, "lines it's.txt");
  writeFileSync(file, Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join("\n") + "\n");

  it("reads a whole file or a line range", async () => {
    expect((await run(readRemote({ path: file, maxBytes: 1000 }))).stdout).toContain("line10\n");
    const ranged = await run(
      readRemote({ path: file, startLine: 3, lineCount: 2, maxBytes: 1000 }),
    );
    expect(ranged.stdout).toBe("line3\nline4\n");
    const tail = await run(readRemote({ path: file, startLine: 9, maxBytes: 1000 }));
    expect(tail.stdout).toBe("line9\nline10\n");
  });

  it("caps bytes and refuses directories and missing files with a stderr reason", async () => {
    const capped = await run(readRemote({ path: file, maxBytes: 8 }), { outputBytes: 8 });
    expect(capped.stdout).toBe("line1\nli");
    expect(capped.truncated).toBe(true);
    for (const path of [root, join(root, "absent")]) {
      const bad = await run(readRemote({ path, maxBytes: 100 }));
      expect(bad.exitCode).toBe(66);
      expect(bad.stderr).toContain("cannot read regular file");
    }
  });

  it("lists entries with directories marked", async () => {
    const dir = join(root, "listing");
    mkdirSync(join(dir, "sub dir"), { recursive: true });
    writeFileSync(join(dir, "a.txt"), "");
    writeFileSync(join(dir, ".hidden"), "");
    symlinkSync("a.txt", join(dir, "link"));
    const result = await run(lsRemote(dir));
    expect(result.stdout.split("\n").filter(Boolean).toSorted()).toEqual(
      [".hidden", "a.txt", "link", "sub dir/"].toSorted(),
    );
  });
});
