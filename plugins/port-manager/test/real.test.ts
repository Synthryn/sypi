import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createSocket } from "node:dgram";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULTS, configuration } from "../src/config.ts";
import { Ports } from "../src/ports.ts";
import { realSystem } from "../src/system.ts";
import { free, list } from "../src/tools.ts";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((undo) => undo()));

/** A node process in a fresh workspace folder that listens on a free loopback port and prints it. */
async function listener(body = "") {
  const workspace = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-ports-")));
  const script = `const s=require("net").createServer().listen(0,"127.0.0.1",()=>console.log(s.address().port));${body}setInterval(()=>{},1000)`;
  const child = spawn(process.execPath, ["-e", script], {
    cwd: workspace,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exited = new Promise<number | null>((done) =>
    child.once("exit", (code, signal) => done(signal ? null : code)),
  );
  cleanups.push(() => {
    child.kill("SIGKILL");
    rmSync(workspace, { recursive: true, force: true });
  });
  const port = await new Promise<number>((done) =>
    child.stdout.once("data", (chunk) => done(Number(String(chunk).trim()))),
  );
  return { workspace, child, port, exited };
}

describe("on this machine", () => {
  it("lists a TCP socket this process listens on, with its pid, command and the workspace mark", async () => {
    const server = createServer().listen(0, "127.0.0.1");
    cleanups.push(() => server.close());
    await new Promise((done) => server.once("listening", done));
    const { port } = server.address() as AddressInfo;
    const found = (await new Ports(realSystem, process.cwd()).scan(DEFAULTS)).listeners.find(
      (l) => l.port === port && l.proto === "tcp",
    );
    expect(found).toMatchObject({ pid: process.pid, addresses: ["127.0.0.1"], workspace: true });
    expect(found?.args).toContain("node");
    expect(found?.user).not.toBe("");
    expect(found?.started).toBeLessThan(Date.now());
  });

  it("lists a UDP socket this process has bound", async () => {
    const socket = createSocket("udp4");
    cleanups.push(() => socket.close());
    await new Promise<void>((done) => socket.bind(0, "127.0.0.1", done));
    const { port } = socket.address();
    const found = (await new Ports(realSystem, process.cwd()).scan(DEFAULTS)).listeners.find(
      (l) => l.port === port && l.proto === "udp",
    );
    expect(found).toMatchObject({ pid: process.pid, addresses: ["127.0.0.1"] });
    const off = await new Ports(realSystem, process.cwd()).scan(configuration({ showUdp: false }));
    expect(off.listeners.some((l) => l.proto === "udp")).toBe(false);
  });

  it("marks a process started from the workspace, and not one started elsewhere", async () => {
    const mine = await listener();
    const ports = new Ports(realSystem, mine.workspace);
    const rows = await list(ports, DEFAULTS, { workspaceOnly: true });
    expect(rows.rows.map((row) => row[0])).toContain(String(mine.port));
    const elsewhere = await list(new Ports(realSystem, process.cwd()), DEFAULTS, {
      filter: String(mine.port),
    });
    expect(elsewhere.rows[0]?.[7]).toBe("no");
  });

  it("ports.free stops the listener with SIGTERM and the port is free", async () => {
    const mine = await listener();
    const result = await free(new Ports(realSystem, mine.workspace), DEFAULTS, { port: mine.port });
    expect(result.status).toBe("ok");
    expect(result.rows).toEqual([[String(mine.child.pid), "node", "SIGTERM", "stopped"]]);
    expect(await mine.exited).toBeNull();
    const after = await list(new Ports(realSystem, mine.workspace), DEFAULTS, {
      filter: String(mine.port),
    });
    expect(after.rows).toEqual([]);
  });

  it("a process that ignores SIGTERM stays until escalateToKill sends SIGKILL", async () => {
    const stubborn = `process.on("SIGTERM",()=>{});`;
    const first = await listener(stubborn);
    const patient = configuration({ killGraceSeconds: 1 });
    const kept = await free(new Ports(realSystem, first.workspace), patient, { port: first.port });
    expect(kept.status).toBe("failed");
    expect(kept.rows[0]?.[3]).toBe("still-running");
    const killed = await free(
      new Ports(realSystem, first.workspace),
      configuration({ killGraceSeconds: 1, escalateToKill: true }),
      { port: first.port },
    );
    expect(killed.rows[0]).toEqual([String(first.child.pid), "node", "SIGKILL", "killed"]);
    expect(await first.exited).toBeNull();
  });
});
