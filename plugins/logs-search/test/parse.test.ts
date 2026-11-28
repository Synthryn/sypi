import { describe, expect, it } from "vitest";
import { fingerprint, parseLine, redactor } from "../src/parse.ts";

const NOW = Date.parse("2026-11-28T12:00:00Z");

describe("parseLine", () => {
  it("reads ISO, slash and syslog times with a level word", () => {
    expect(parseLine("2026-11-28T10:00:00Z ERROR boom", NOW)).toMatchObject({
      level: "error",
      at: Date.parse("2026-11-28T10:00:00Z"),
      message: "boom",
    });
    expect(parseLine("2026/11/28 10:00:00 [warn] careful", NOW)).toMatchObject({
      level: "warn",
      message: "careful",
    });
    const syslog = parseLine("Nov 27 23:10:09 host sshd[3]: FATAL: bad", NOW);
    expect(syslog.level).toBe("fatal");
    expect(new Date(syslog.at ?? 0).getMonth()).toBe(10);
  });

  it("reads JSON lines with their usual field names and numeric levels", () => {
    expect(
      parseLine('{"time":"2026-11-28T10:00:00Z","level":"error","msg":"disk full"}', NOW),
    ).toMatchObject({
      level: "error",
      message: "disk full",
      at: Date.parse("2026-11-28T10:00:00Z"),
    });
    expect(parseLine('{"ts":1795860000,"level":50,"message":"x"}', NOW).level).toBe("error");
  });

  it("reads key=value levels, prose, and the macOS compact types", () => {
    expect(parseLine("ts=1 level=warn msg=slow", NOW).level).toBe("warn");
    expect(parseLine("Unhandled exception in worker", NOW).level).toBe("error");
    expect(parseLine("all fine here", NOW).level).toBe("");
    expect(
      parseLine("2026-11-28 11:00:00.123 E  kernel[0:1] disk full", NOW, "macos"),
    ).toMatchObject({ level: "error", message: "kernel[0:1] disk full" });
    expect(parseLine("2026-11-28 11:00:01.123 Df launchd[1:2] hi", NOW, "macos").level).toBe(
      "info",
    );
  });
});

describe("fingerprint", () => {
  it("is the same for messages that differ in ids, numbers, addresses and quoted values", () => {
    const a = fingerprint(
      'user "alice" 10.0.0.1:80 failed after 12ms (id 7f3a9c10-1b2c-4d5e-8f90-a1b2c3d4e5f6)',
    );
    const b = fingerprint(
      'user "bob" 10.9.9.9:81 failed after 9000ms (id 00000000-1b2c-4d5e-8f90-a1b2c3d4e5f6)',
    );
    expect(a).toBe(b);
    expect(fingerprint("disk full")).not.toBe(fingerprint("disk empty"));
  });
});

describe("redactor", () => {
  it("hides tokens, keys, credentials in URLs and JSON secrets", () => {
    const hide = redactor([]);
    const out = hide(
      'Authorization: Bearer abcdefghijklmnop1234 key=sk-abcdefghijklmnopqrstuvwx url=https://u:pw123@host/x {"password":"hunter2","note":"ok"} AKIAABCDEFGHIJKLMNOP',
    );
    for (const secret of [
      "abcdefghijklmnop1234",
      "sk-abcdef",
      "pw123",
      "hunter2",
      "AKIAABCDEFGHIJKLMNOP",
    ])
      expect(out).not.toContain(secret);
    expect(out).toContain('"note":"ok"');
  });
});
