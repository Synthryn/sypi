import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

test("a home with a live runtime is neither checked nor changed", async () => {
  const directory = await newHome();
  writeFileSync(
    join(directory, "runtime.sock.lock"),
    JSON.stringify({ pid: process.pid, token: "a".repeat(32) }),
    { mode: 0o600 },
  );
  writeFileSync(join(directory, "journal.sqlite"), "not a database", { mode: 0o600 });

  const report = await doctor(directory, "--fix");

  expect(report.text).toContain(`running (process ${process.pid})`);
  expect(report.code).toBe(1);
  expect(readFileSync(join(directory, "journal.sqlite"), "utf8")).toBe("not a database");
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
  expect(text).toContain("colour depth: truecolor (from COLORTERM=truecolor");
  expect((await doctor(directory)).text).toContain("colour depth: monochrome (from TERM=;");
});
