import { describe, expect, it } from "vitest";
import { endpoint, lsof, lsofCwd, netstat, ps, ss, type Socket } from "../src/parse.ts";
import { fixture } from "./helpers.ts";

const brief = (sockets: Socket[]) =>
  sockets.map((s) => `${s.proto} ${s.address}:${s.port} ${s.pid ?? "-"} ${s.command}`);

describe("endpoint", () => {
  it.each([
    ["127.0.0.1:3000", "127.0.0.1", 3000],
    ["*:8080", "*", 8080],
    ["[::1]:5173", "::1", 5173],
    [":::22", "::", 22],
    ["127.0.0.53%lo:53", "127.0.0.53", 53],
  ])("reads %s", (name, address, port) => {
    expect(endpoint(name)).toEqual({ address, port });
  });

  it.each(["*:*", "0.0.0.0:0", "host:99999", "nocolon"])("refuses %s", (name) => {
    expect(endpoint(name)).toBeUndefined();
  });
});

describe("lsof (recorded on macOS)", () => {
  it("keeps the TCP sockets that listen, one per port", () => {
    expect(brief(lsof(fixture("macos-lsof-tcp.txt")))).toEqual([
      "tcp *:63205 387 rapportd",
      "tcp *:63206 387 rapportd",
      "tcp 127.0.0.1:8787 721 collie",
      "tcp 127.0.0.1:50653 3853 node",
      "tcp 127.0.0.1:5037 5835 adb",
    ]);
  });

  it("keeps the UDP sockets that are bound to a port and have no peer", () => {
    expect(brief(lsof(fixture("macos-lsof-udp.txt")))).toEqual([
      "udp *:60284 389 sharingd",
      "udp *:5353 5835 adb",
      "udp 127.0.0.1:49412 5835 adb",
      "udp *:5353 5835 adb",
      "udp *:5353 5835 adb",
    ]);
  });

  it("drops an established TCP connection", () => {
    const text = "p9\ncnode\nf3\ntIPv4\nPTCP\nn127.0.0.1:1->127.0.0.1:2\nTST=ESTABLISHED\n";
    expect(lsof(text)).toEqual([]);
  });

  it("reads the working folders", () => {
    expect([...lsofCwd(fixture("macos-cwd.txt"))]).toEqual([
      [387, "/"],
      [721, "/Users/dev/tools"],
      [3853, "/work/app"],
      [5835, "/Users/dev"],
    ]);
  });
});

describe("ss (Linux)", () => {
  it("reads owners, several owners of one socket, and sockets whose owner is hidden", () => {
    expect(brief(ss(fixture("linux-ss.txt")))).toEqual([
      "tcp 127.0.0.1:3000 4242 node",
      "tcp ::1:3000 4242 node",
      "tcp 0.0.0.0:22 - ",
      "tcp :::22 - ",
      "tcp 0.0.0.0:8080 801 nginx",
      "tcp 0.0.0.0:8080 802 nginx",
      "udp 127.0.0.53:53 612 systemd-resolve",
      "udp 0.0.0.0:5353 700 avahi-daemon",
    ]);
  });

  it("ignores a TCP socket that is not listening", () => {
    const text = 'tcp ESTAB 0 0 10.0.0.2:5000 10.0.0.9:443 users:(("curl",pid=7,fd=3))';
    expect(ss(text)).toEqual([]);
  });
});

describe("netstat (Linux)", () => {
  it("skips the headers, reads PID/Program, and treats a UDP line as having no state", () => {
    expect(brief(netstat(fixture("linux-netstat.txt")))).toEqual([
      "tcp 127.0.0.1:3000 4242 node",
      "tcp 0.0.0.0:22 - ",
      "tcp :::22 - ",
      "tcp ::1:3000 4242 node",
      "tcp 0.0.0.0:3306 930 mysqld",
      "udp 127.0.0.53:53 612 systemd-resolve",
      "udp 0.0.0.0:5353 700 avahi-daemon",
      "udp :::5353 700 avahi-daemon",
    ]);
  });
});

describe("ps", () => {
  it("reads user, start time and the whole command line", () => {
    const found = ps(fixture("linux-ps.txt"));
    const node = found.get(4242);
    expect(node?.user).toBe("dev");
    expect(node?.args).toBe("node /work/app/server.js --port 3000");
    // The date is read in local time, so it round-trips whatever the zone.
    expect(new Date(node?.started ?? 0).getHours()).toBe(9);
    expect(new Date(node?.started ?? 0).getDate()).toBe(27);
    expect(found.get(612)?.user).toBe("systemd+");
    expect(found.size).toBe(5);
  });

  it("reads the padded dates macOS prints", () => {
    const found = ps(fixture("macos-ps.txt"));
    expect(new Date(found.get(3853)?.started ?? 0).getMonth()).toBe(10);
    expect(found.get(5835)?.args).toBe("adb -L tcp:5037 fork-server server --reply-fd 4");
  });
});
