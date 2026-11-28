import { chmodSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { app, cleanup, NOW, project } from "./helpers.ts";

afterEach(cleanup);

it("a glob skips excluded folders, binary files and links that leave the workspace, newest file first", async () => {
  const outside = project({ "secret.log": "ERROR outside secret\n" });
  const box = project({
    "node_modules/pkg/dep.log": "ERROR from a dependency\n",
    "logs/bin.log": "ERROR a\0binary\n",
    "logs/new.log": "ERROR in the new one\n",
  });
  symlinkSync(join(outside.root, "secret.log"), join(box.root, "logs/escape.log"));
  const found = app(box, { sources: [{ name: "w", kind: "file", target: "**/*.log" }] });
  const result = await found.call("logs.search", { group: false });
  const text = JSON.stringify(result.rows);
  expect(text).toContain("in the new one");
  expect(text).not.toContain("dependency");
  expect(text).not.toContain("outside secret");
  expect(text).not.toContain("binary");
  const listed = await found.call("logs.sources");
  expect(listed.rows).toEqual([["w", "file", "**/*.log", "4 files"]]);
});

it("an absolute path in the settings is read where it is; no match is said, not failed", async () => {
  const other = project({ "var/system.log": "2026-11-28T11:00:00Z ERROR disk full\n" });
  const box = app(project(), {
    sources: [
      { name: "sys", kind: "file", target: join(other.root, "var/system.log") },
      { name: "none", kind: "file", target: "missing/*.log" },
    ],
  });
  expect((await box.call("logs.search", { source: "sys" })).rows[0]?.[4]).toBe("disk full");
  const none = await box.call("logs.search", { source: "none" });
  expect(none.matches).toBe(0);
  expect(none.summary).toContain("no file matches");
});

it("file sources honour since by file time and read many files with their names", async () => {
  const box = project({ "logs/two.log": "ERROR second file\n" });
  const found = app(box, { sources: [{ name: "app", kind: "file", target: "logs/*.log" }] });
  const result = await found.call("logs.search", { group: false });
  expect(new Set(result.rows.map((row) => row[2]))).toEqual(
    new Set(["app:logs/app.log", "app:logs/two.log"]),
  );
  utimesSync(join(box.root, "logs/app.log"), NOW / 1000 - 7200, NOW / 1000 - 7200);
  const recent = await found.call("logs.search", { since: "1h", level: "any" });
  expect(recent.matches).toBe(1);
});

it("journald, docker and podman sources run read-only commands and their lines are understood", async () => {
  const box = project();
  writeFileSync(join(box.bin, "podman"), '#!/bin/sh\necho "podman $@" >&2\n');
  chmodSync(join(box.bin, "podman"), 0o755);
  const found = app(box, {
    sources: [
      { name: "web", kind: "journal", target: "nginx.service" },
      { name: "api", kind: "docker", target: "api-1" },
      { name: "pod", kind: "podman", target: "worker" },
    ],
  });
  const journal = await found.call("logs.search", { source: "web", since: "1h" });
  expect(journal.rows[0]).toEqual([
    "error",
    "1",
    "2026-11-28T11:00:00+0000",
    "2026-11-28T11:00:00+0000",
    expect.stringContaining("Connection refused"),
    "web",
  ]);
  const docker = await found.call("logs.search", { source: "api", since: "2h" });
  expect(docker.rows.map((row) => row[4])).toEqual(["container crashed code 137"]);
  await found.call("logs.search", { source: "pod" });
  const calls = box.calls();
  expect(calls).toContain(
    `journalctl|-u|nginx.service|--no-pager|-o|short-iso|--since|@${Math.floor(Date.parse("2026-11-28T11:00:00Z") / 1000)}|`,
  );
  expect(
    calls.some(
      (line) => line === `docker|logs|--timestamps|--since|2026-11-28T10:00:00.000Z|api-1|`,
    ),
  ).toBe(true);
});

it("a program that fails is a note in the result, and the other sources still answer", async () => {
  const box = project();
  mkdirSync(join(box.root, "bad"));
  writeFileSync(
    join(box.root, "bad/docker"),
    "#!/bin/sh\necho 'Cannot connect to the Docker daemon' >&2\nexit 1\n",
  );
  chmodSync(join(box.root, "bad/docker"), 0o755);
  const found = app(box, {
    path: [join(box.root, "bad")],
    sources: [
      { name: "api", kind: "docker", target: "api-1" },
      { name: "app", kind: "file", target: "logs/app.log" },
    ],
  });
  const result = await found.call("logs.search", { source: "all" });
  expect(result.matches).toBe(6);
  expect(result.summary).toContain("api: docker exited 1: Cannot connect to the Docker daemon");
});

it("the macOS log reads with a predicate on a Mac and is refused elsewhere", async () => {
  const box = project();
  const found = app(box, {
    sources: [{ name: "mac", kind: "macos", target: 'process == "kernel"' }],
  });
  const result = await found.call("logs.search", { source: "mac", since: "2h" });
  const mac = process.platform === "darwin";
  expect(result.refused).toBe(!mac);
  expect(result.rows.map((row) => row[0] ?? "")).toEqual(mac ? ["error"] : []);
  expect(box.calls().filter((line) => line.startsWith("log|"))).toEqual(
    mac ? ['log|show|--style|compact|--predicate|process == "kernel"|--last|120m|'] : [],
  );
});

it("sources with a name or target that could act as an option are refused when the settings load", async () => {
  const box = app(project(), { sources: [{ name: "x", kind: "docker", target: "--all" }] });
  await expect(box.call("logs.search")).rejects.toThrow("must not start with -");
});
