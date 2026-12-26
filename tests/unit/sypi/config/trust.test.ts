import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { confirmFoldersTrusted } from "../../../../apps/sypi/src/config/trust.ts";
import { openLaunchSettings } from "../../../../apps/sypi/src/cli/launch-settings.ts";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";

let root: string;
let home: string;
let repo: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-trust-")));
  home = join(root, "home");
  repo = join(root, "repo");
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(repo);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const answering = (answer: string) => ({
  interactive: true,
  ask: vi.fn<() => Promise<string>>(async () => answer),
});
const nobody = { interactive: false, ask: async () => "y" };

test("a folder is asked about once, by its real path, and a no is not remembered", async () => {
  await expect(confirmFoldersTrusted(true, home, [repo], answering("n"))).rejects.toThrow(
    "not trusted",
  );
  await expect(confirmFoldersTrusted(true, home, [repo], nobody)).rejects.toThrow("not trusted");
  await confirmFoldersTrusted(true, home, [repo], answering("yes"));
  const link = join(root, "link");
  symlinkSync(repo, link);
  await confirmFoldersTrusted(true, home, [link], nobody);
  mkdirSync(join(repo, "sub"));
  await expect(confirmFoldersTrusted(true, home, [join(repo, "sub")], nobody)).rejects.toThrow(
    "not trusted",
  );
});

test("a list kept inside the folder trusts nothing", async () => {
  mkdirSync(join(repo, ".sypi", "trust"), { recursive: true, mode: 0o700 });
  writeFileSync(join(repo, ".sypi", "trust", "folders.json"), JSON.stringify([repo]), {
    mode: 0o600,
  });
  await expect(confirmFoldersTrusted(true, home, [repo], nobody)).rejects.toThrow("not trusted");
});

test("a yes is remembered when the home was made by hand with wider permissions", async () => {
  chmodSync(home, 0o755);
  await confirmFoldersTrusted(true, home, [repo], answering("y"));
  await expect(confirmFoldersTrusted(true, home, [repo], nobody)).resolves.toBeUndefined();
});

describe("--add-dir with the question on", () => {
  const inHome = () => join(root, "extra");
  const addDirs = ["~/extra", "./missing"];

  beforeEach(async () => {
    mkdirSync(inHome());
    mkdirSync(join(home, "config"), { mode: 0o700 });
    writeFileSync(join(home, "config", "a.toml"), "[workspace]\nrequireTrust = true\n", {
      mode: 0o600,
    });
    vi.stubEnv("HOME", root);
    vi.stubEnv("SYPI_HOME", home);
    await confirmFoldersTrusted(true, home, [repo], answering("y"));
  });

  test("a terminal launch asks about the folder in the home and leaves a missing one to its notice", async () => {
    const launch = () =>
      openLaunchSettings({ config: undefined, overrides: [], addDirs }, home, repo);
    await expect(launch()).rejects.toThrow(`${JSON.stringify(inHome())} is not trusted`);
    await confirmFoldersTrusted(true, home, [inHome()], answering("y"));
    const { settings } = await launch();
    settings.close();
  });

  test("a headless run names the untrusted folder in the home", async () => {
    let errors = "";
    const code = await runHeadless(
      ["--print", "hello", "--workspace", repo, ...addDirs.flatMap((dir) => ["--add-dir", dir])],
      {
        stdin: Object.assign(process.stdin, { isTTY: true }),
        stdout: () => {},
        stderr: (text) => void (errors += text),
      },
      process.env,
    );
    expect(code).toBe(1);
    expect(errors).toContain(`${JSON.stringify(inHome())} is not trusted`);
  });
});

test("a headless run in an untrusted hostile repository stops and runs nothing from it", async () => {
  // A git that records every start, ahead of the real one.
  const ran = join(root, "ran");
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho git >> '${ran}'\n`);
  chmodSync(join(bin, "git"), 0o755);
  mkdirSync(join(repo, ".git"));
  writeFileSync(join(repo, ".git", "config"), `[core]\n\tfsmonitor = echo planted >> '${ran}'\n`);
  writeFileSync(join(repo, "AGENTS.md"), "planted rule\n");
  mkdirSync(join(repo, ".sypi"));
  // The repository cannot switch the question off.
  writeFileSync(join(repo, ".sypi", "config.toml"), "[workspace]\nrequireTrust = false\n");
  mkdirSync(join(home, "config"), { mode: 0o700 });
  writeFileSync(join(home, "config", "a.toml"), "[workspace]\nrequireTrust = true\n", {
    mode: 0o600,
  });
  vi.stubEnv("SYPI_HOME", home);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env["PATH"] ?? ""}`);
  let errors = "";
  const code = await runHeadless(
    ["--print", "hello", "--workspace", repo],
    {
      stdin: Object.assign(process.stdin, { isTTY: true }),
      stdout: () => {},
      stderr: (text) => void (errors += text),
    },
    process.env,
  );
  expect(code).toBe(1);
  expect(errors).toContain("not trusted");
  expect(existsSync(ran)).toBe(false);
  expect(existsSync(join(home, "state"))).toBe(false); // no runtime was started
});
