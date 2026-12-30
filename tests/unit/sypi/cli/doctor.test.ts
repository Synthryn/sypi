import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/doctor.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function newHome(): Promise<string> {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "sypi-doctor-test-")));
  homes.push(directory);
  await (await openJournal(join(directory, "journal.sqlite"))).close();
  return directory;
}

async function doctor(directory: string, ...args: string[]) {
  let text = "";
  const io = {
    cwd: directory,
    env: {},
    out: (part: string) => void (text += part),
    err: (part: string) => void (text += part),
  };
  const code = await run(["--state-directory", directory, ...args], io as never);
  return { code, text };
}

test("a healthy home passes and is left as it was", async () => {
  const directory = await newHome();
  const before = readFileSync(join(directory, "journal.sqlite"));

  const report = await doctor(directory);

  expect(report.text).toContain("integrity: ok");
  expect(report.text).toContain("turns left running: 0");
  expect(report.code).toBe(0);
  expect(readFileSync(join(directory, "journal.sqlite")).equals(before)).toBe(true);
});

test("a damaged journal is reported, and --fix sets it aside and builds a sound one", async () => {
  const directory = await newHome();
  const journal = join(directory, "journal.sqlite");
  const bytes = readFileSync(journal);
  // Every other page after the first, so the file still opens but its tables do not hold together.
  for (let page = 1; page * 4096 < bytes.length; page += 2)
    bytes.fill(0x5a, page * 4096, (page + 1) * 4096);
  writeFileSync(journal, bytes);

  const report = await doctor(directory);
  expect(report.text).toContain("the journal is damaged");
  expect(report.code).toBe(1);

  const fixed = await doctor(directory, "--fix");
  expect(fixed.text).toContain("integrity: ok");
  expect(fixed.code).toBe(0);
  const rebuilt = new DatabaseSync(journal, { readOnly: true });
  expect(rebuilt.prepare("PRAGMA integrity_check").get()?.["integrity_check"]).toBe("ok");
  rebuilt.close();
});

const lock = (directory: string, pid: number) =>
  writeFileSync(
    join(directory, "runtime.sock.lock"),
    JSON.stringify({ pid, token: "a".repeat(32) }),
    { mode: 0o600 },
  );

test("a home with a live runtime is checked and not changed", async () => {
  const directory = await newHome();
  lock(directory, process.pid);

  const report = await doctor(directory);
  expect(report.text).toContain(`running (process ${process.pid})`);
  expect(report.text).toContain("sessions this folder cannot open: 0");
  expect(report.code).toBe(0);

  writeFileSync(join(directory, "journal.sqlite"), "not a database", { mode: 0o600 });
  const broken = await doctor(directory, "--fix");
  expect(broken.text).toContain("the journal is damaged");
  expect(broken.code).toBe(1);
  expect(readFileSync(join(directory, "journal.sqlite"), "utf8")).toBe("not a database");
});

test("a stale lock fails the check until --fix removes it", async () => {
  const directory = await newHome();
  // No process has this id: it is past every system's limit.
  lock(directory, 2 ** 30);

  const report = await doctor(directory);
  expect(report.text).toContain("stale lock: runtime.sock.lock");
  expect(report.code).toBe(1);

  const fixed = await doctor(directory, "--fix");
  expect(fixed.code).toBe(0);
  expect(existsSync(join(directory, "runtime.sock.lock"))).toBe(false);
});

test("--fix passes over a lock it cannot take and still repairs the rest", async () => {
  const directory = await newHome();
  // A dead owner with a token no lock is written with: listed as stale, refused when taken.
  writeFileSync(join(directory, "a.lock"), JSON.stringify({ pid: 2 ** 30, token: "not-a-token" }), {
    mode: 0o600,
  });
  lock(directory, 2 ** 30);

  const fixed = await doctor(directory, "--fix");
  expect(fixed.text).toContain("repaired; checking again");
  expect(existsSync(join(directory, "runtime.sock.lock"))).toBe(false);
  expect(existsSync(join(directory, "a.lock"))).toBe(true);
  expect(fixed.code).toBe(1);
});

test("an unreadable lock is named with its way out, not with a repair that leaves it", async () => {
  const directory = await newHome();
  writeFileSync(join(directory, "broken.lock"), "rubbish", { mode: 0o600 });

  const report = await doctor(directory);
  expect(report.code).toBe(1);
  expect(report.text).toContain("unreadable lock: broken.lock (--fix leaves it; delete ");
  expect(report.text).not.toContain("to repair.");

  lock(directory, 2 ** 30);
  expect((await doctor(directory)).text).toContain("--fix` to repair.");
});

test("names the graphics route and the colour depth with what they were read from", async () => {
  const directory = await newHome();
  let text = "";
  const io = {
    cwd: directory,
    env: { TERM: "xterm-kitty", COLORTERM: "truecolor", SSH_TTY: "/dev/pts/1" },
    out: (part: string) => void (text += part),
    err: (part: string) => void (text += part),
  };
  await run(["--state-directory", directory], io as never);

  expect(text).toMatch(/graphics: \w+, route ssh \(\w+, from [^)]+\)/);
  expect(text).toContain("the environment.renderer setting can override it");
  expect(text).toContain("colour depth: truecolor (from COLORTERM=truecolor");
  expect((await doctor(directory)).text).toContain("colour depth: monochrome (from TERM=;");
});
