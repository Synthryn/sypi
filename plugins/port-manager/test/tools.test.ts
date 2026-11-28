import { describe, expect, it } from "vitest";
import { app, linux, macos } from "./helpers.ts";

const sent = (signals: [number, string | number][]) => signals.filter(([, signal]) => signal !== 0);

describe("ports.list on the recorded macOS machine (lsof)", () => {
  it("lists TCP and UDP with process, pid, user, start time and the workspace's own first", async () => {
    const result = await app(macos).tool("ports.list");
    expect(result.source).toBe("lsof");
    expect(result.columns).toEqual([
      "port",
      "proto",
      "address",
      "pid",
      "process",
      "user",
      "started",
      "workspace",
      "command",
    ]);
    expect(result.rows.map((row) => row.slice(0, 5).join(" "))).toEqual([
      "50653 tcp 127.0.0.1 3853 node",
      "5037 tcp 127.0.0.1 5835 adb",
      "5353 udp * 5835 adb",
      "8787 tcp 127.0.0.1 721 collie",
      "49412 udp 127.0.0.1 5835 adb",
      "60284 udp * 389 sharingd",
      "63205 tcp * 387 rapportd",
      "63206 tcp * 387 rapportd",
    ]);
    const [node] = result.rows;
    expect(node?.slice(5)).toEqual([
      "dev",
      "2026-11-28 06:43",
      "yes",
      "/usr/local/bin/node /work/app/node_modules/.bin/vite --port 50653",
    ]);
    expect(result.summary).toBe("8 listening ports, 1 started from this workspace.");
  });

  it("filters by words, protocol and workspace, and limits the rows", async () => {
    const machine = app(macos);
    const adb = await machine.tool("ports.list", { filter: ":5037" });
    expect(adb.rows.map((row) => row[3])).toEqual(["5835", "5835", "5835"]);
    expect((await machine.tool("ports.list", { filter: "adb 5353" })).rows).toHaveLength(1);
    expect((await machine.tool("ports.list", { protocol: "udp" })).rows).toHaveLength(3);
    const own = await machine.tool("ports.list", { workspaceOnly: true });
    expect(own.rows.map((row) => row[0])).toEqual(["50653"]);
    const limited = await machine.tool("ports.list", { limit: 2 });
    expect(limited.rows).toHaveLength(2);
    expect(limited.truncated).toBe(true);
  });

  it("refuses with a reason where lsof is missing, and rejects arguments it does not take", async () => {
    const result = await app({ ...macos, programs: [] }).tool("ports.list");
    expect(result).toMatchObject({ status: "refused", refused: true });
    expect(result.summary).toContain("lsof was not found");
    await expect(app(macos).tool("ports.list", { protocol: "sctp" })).rejects.toThrow("tcp or udp");
    await expect(app(macos).tool("ports.list", { port: 1 })).rejects.toThrow("Invalid input");
  });

  it("answers refused and runs nothing while the plugin is turned off", async () => {
    const machine = app(macos, { enabled: false });
    expect(await machine.tool("ports.list")).toMatchObject({ status: "refused", refused: true });
    expect(machine.ran).toEqual([]);
  });
});

describe("ports.list on the recorded Linux machine", () => {
  it("reads ss: one row for a socket on IPv4 and IPv6, one per process, hidden owners without a pid", async () => {
    const machine = app(linux("ss"));
    const result = await machine.tool("ports.list");
    expect(result.source).toBe("ss");
    expect(machine.ran[0]).toBe("/usr/bin/ss -Hlnptu");
    expect(result.rows.map((row) => row.slice(0, 5).join(" "))).toEqual([
      "3000 tcp 127.0.0.1, ::1 4242 node",
      "22 tcp *  ",
      "53 udp 127.0.0.53 612 systemd-resolve",
      "5353 udp * 700 avahi-daemon",
      "8080 tcp * 801 nginx",
      "8080 tcp * 802 nginx",
    ]);
    expect(result.rows[0]?.[7]).toBe("yes");
  });

  it("reads netstat when the setting names it, and TCP only when UDP is off", async () => {
    const machine = app(linux("netstat"), { tool: "netstat", showUdp: false });
    const result = await machine.tool("ports.list");
    expect(result.source).toBe("netstat");
    expect(machine.ran[0]).toBe("/usr/bin/netstat -lntp");
    expect(result.rows.map((row) => row[0])).toContain("3306");
  });

  it("falls back from ss to netstat on auto", async () => {
    const result = await app(linux("netstat")).tool("ports.list");
    expect(result.source).toBe("netstat");
    expect(result.rows[0]?.slice(0, 5)).toEqual(["3000", "tcp", "127.0.0.1, ::1", "4242", "node"]);
  });

  it("counts a process whose command line names the workspace unless matchCommand is off", async () => {
    const hidden = { ...linux("ss"), cwd: {} };
    const on = await app(hidden).tool("ports.list", { workspaceOnly: true });
    expect(on.rows.map((row) => row[0])).toEqual(["3000"]);
    const off = await app(hidden, { matchCommand: false }).tool("ports.list", {
      workspaceOnly: true,
    });
    expect(off.rows).toEqual([]);
  });
});

describe("ports.free", () => {
  it("sends SIGTERM, sees the process end and reports the port free", async () => {
    const machine = app(linux("ss"));
    const result = await machine.tool("ports.free", { port: 3000 });
    expect(sent(machine.signals)).toEqual([[4242, "SIGTERM"]]);
    expect(result).toMatchObject({
      status: "ok",
      columns: ["pid", "process", "signal", "result"],
      rows: [["4242", "node", "SIGTERM", "stopped"]],
    });
    expect(result.summary).toBe(
      "Port 3000 is free. node (pid 4242) on port 3000 stopped with SIGTERM.",
    );
  });

  it("leaves a process that ignores SIGTERM running, and says the port is still in use", async () => {
    const machine = app(macos);
    const result = await machine.tool("ports.free", { port: 5037, protocol: "tcp" });
    expect(sent(machine.signals)).toEqual([[5835, "SIGTERM"]]);
    expect(result.status).toBe("failed");
    expect(result.rows).toEqual([["5835", "adb", "SIGTERM", "still-running"]]);
    expect(result.summary).toContain("Port 5037 is still in use");
  });

  it("sends SIGKILL after the grace time only when escalateToKill is on", async () => {
    const machine = app(macos, { escalateToKill: true, killGraceSeconds: 2 });
    const result = await machine.tool("ports.free", { port: 5037, protocol: "tcp" });
    expect(sent(machine.signals)).toEqual([
      [5835, "SIGTERM"],
      [5835, "SIGKILL"],
    ]);
    expect(result.status).toBe("ok");
    expect(result.rows).toEqual([["5835", "adb", "SIGKILL", "killed"]]);
  });

  it("waits the grace time from the setting before it gives up", async () => {
    const machine = app(macos, { killGraceSeconds: 1 });
    await machine.tool("ports.free", { port: 5037, protocol: "tcp" });
    const polls = machine.signals.filter(([, signal]) => signal === 0).length;
    const long = app(macos, { killGraceSeconds: 5 });
    await long.tool("ports.free", { port: 5037, protocol: "tcp" });
    expect(long.signals.filter(([, signal]) => signal === 0).length).toBeGreaterThan(polls * 3);
  });

  it("force sends SIGKILL at once", async () => {
    const machine = app(macos);
    const result = await machine.tool("ports.free", { port: 5037, force: true });
    expect(sent(machine.signals)).toEqual([[5835, "SIGKILL"]]);
    expect(result.rows).toEqual([["5835", "adb", "SIGKILL", "killed"]]);
  });

  it("refuses a port nobody listens on, a hidden owner, and this session's own process", async () => {
    const machine = app(linux("ss"));
    expect((await machine.tool("ports.free", { port: 9 })).summary).toBe(
      "Nothing is listening on port 9.",
    );
    const hidden = await machine.tool("ports.free", { port: 22 });
    expect(hidden).toMatchObject({ status: "refused", refused: true });
    expect(hidden.summary).toContain("not visible");
    const own = app({
      ...linux("ss"),
      output: (program) =>
        program === "ss"
          ? {
              code: 0,
              stdout: `tcp LISTEN 0 1 127.0.0.1:4000 0.0.0.0:* users:(("node",pid=${process.pid},fd=3))\n`,
            }
          : undefined,
    });
    expect((await own.tool("ports.free", { port: 4000 })).summary).toContain(
      "not stopped by this plugin",
    );
    expect(sent([...machine.signals, ...own.signals])).toEqual([]);
  });

  it("rejects a port that is not a port number", async () => {
    const machine = app(linux("ss"));
    await expect(machine.tool("ports.free", {})).rejects.toThrow("port must be");
    await expect(machine.tool("ports.free", { port: 70000 })).rejects.toThrow("port must be");
    await expect(machine.tool("ports.free", { port: "3000" })).rejects.toThrow("port must be");
    expect(machine.signals).toEqual([]);
  });
});
