import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import {
  DirenvEnvironment,
  DirenvSecrets,
  nonInteractiveEnvironment,
  setCommandEnvSettings,
} from "../../../../packages/runtime/src/commands/command-env.ts";
import {
  HELD_SECRET_MIN_LENGTH,
  Redactor,
} from "../../../../packages/runtime/src/redaction/redactor.ts";

let root: string;
let bin: string;
let log: string;
const savedPath = process.env["PATH"];

/** A stand-in for direnv: a marker file blocks it, otherwise it exports what the .envrc holds. */
function fakeDirenv(): void {
  const script = join(bin, "direnv");
  writeFileSync(
    script,
    `#!/bin/sh
echo run >> "${log}"
if [ -f "${root}/block.flag" ]; then
  echo "direnv: error $PWD/.envrc is blocked. Run \\\`direnv allow\\\` to approve its content" >&2
  exit 0
fi
if [ -f "${root}/extra.flag" ]; then
  printf '{"DATABASE_URL":"postgres://u:hunter2pw@db/app","PATH":"/opt/tool/bin:/usr/bin","FLAG":"1","SMALL":"abc","HOME_DIR":"/srv/project"}'
  exit 0
fi
printf '{"FROM_ENVRC":"%s","API_TOKEN":"tok-abcdef123456","DIRENV_DIFF":"x","GONE":null}' "$(cat .envrc)"
`,
  );
  chmodSync(script, 0o755);
}

const runs = () => readFileSync(log, "utf8").split("\n").filter(Boolean).length;
const ports = (answer: boolean | null = true) => {
  const told: string[] = [];
  const asked: string[] = [];
  return {
    told,
    asked,
    consent: async (envrc: string) => {
      asked.push(envrc);
      return answer ?? undefined;
    },
    inform: (title: string) => void told.push(title),
  };
};
const project = (name: string, content = "one") => {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, ".envrc"), content);
  return dir;
};

beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cmdenv-"));
  bin = join(root, "bin");
  log = join(root, "log");
  mkdirSync(bin);
  writeFileSync(log, "");
  fakeDirenv();
  process.env["PATH"] = `${bin}:${savedPath}`;
});
afterEach(() => {
  process.env["PATH"] = savedPath;
  setCommandEnvSettings({ nonInteractive: true, direnv: false });
  rmSync(root, { recursive: true, force: true });
});

describe("non-interactive defaults", () => {
  it("are on by default, follow the setting, and a call's choice wins", () => {
    assert.equal(nonInteractiveEnvironment()["GIT_TERMINAL_PROMPT"], "0");
    assert.equal(nonInteractiveEnvironment()["PAGER"], "cat");
    setCommandEnvSettings({ nonInteractive: false });
    assert.deepEqual(nonInteractiveEnvironment(), {});
    assert.equal(nonInteractiveEnvironment(true)["GIT_PAGER"], "cat");
    setCommandEnvSettings({ nonInteractive: true });
    assert.deepEqual(nonInteractiveEnvironment(false), {});
  });
});

describe("direnv", () => {
  it("loads the exported variables, leaving out unset ones and direnv's own", async () => {
    const dir = project("allowed");
    const env = await new DirenvEnvironment().load(dir, ports());
    assert.deepEqual(env, { FROM_ENVRC: "one", API_TOKEN: "tok-abcdef123456" });
  });

  it("asks once per .envrc and loads nothing when declined", async () => {
    const dir = project("declined");
    const direnv = new DirenvEnvironment();
    const declined = ports(false);
    assert.deepEqual(await direnv.load(dir, declined), {});
    assert.deepEqual(await direnv.load(dir, declined), {});
    assert.equal(declined.asked.length, 1);
    assert.equal(runs(), 0);
  });

  it("asks again later when nobody could be asked", async () => {
    const dir = project("nobody");
    const direnv = new DirenvEnvironment();
    const absent = ports(null);
    assert.deepEqual(await direnv.load(dir, absent), {});
    assert.deepEqual(await direnv.load(dir, ports(true)), {
      FROM_ENVRC: "one",
      API_TOKEN: "tok-abcdef123456",
    });
    assert.equal(absent.asked.length, 1);
  });

  it("does not load a blocked .envrc, tells the person once, and looks again after direnv allow", async () => {
    const dir = project("blocked");
    writeFileSync(join(root, "block.flag"), "");
    const direnv = new DirenvEnvironment();
    const p = ports();
    assert.deepEqual(await direnv.load(dir, p), {});
    assert.deepEqual(await direnv.load(dir, p), {});
    assert.deepEqual(p.told, [".envrc is blocked"]);
    rmSync(join(root, "block.flag"));
    assert.equal((await direnv.load(dir, p))["FROM_ENVRC"], "one");
  });

  it("asks direnv on every command, so a later deny or an edit takes effect", async () => {
    const dir = project("fresh");
    const direnv = new DirenvEnvironment();
    const p = ports();
    assert.equal((await direnv.load(dir, p))["FROM_ENVRC"], "one");
    writeFileSync(join(dir, ".envrc"), "two");
    assert.equal((await direnv.load(dir, p))["FROM_ENVRC"], "two");
    assert.equal(runs(), 2);
    writeFileSync(join(root, "block.flag"), "");
    assert.deepEqual(await direnv.load(dir, p), {});
    assert.deepEqual(p.told, [".envrc is blocked"]);
    assert.equal(p.asked.length, 1);
  });

  it("keeps consent and notices per session: approving or declining in one does not decide another", async () => {
    const dir = project("shared");
    const secrets = new DirenvSecrets();
    const a = new DirenvEnvironment(undefined, secrets);
    const b = new DirenvEnvironment(undefined, secrets);
    const yes = ports(true);
    assert.equal((await a.load(dir, yes))["FROM_ENVRC"], "one");
    const no = ports(false);
    assert.deepEqual(await b.load(dir, no), {});
    assert.equal(no.asked.length, 1);
    assert.deepEqual(await b.load(dir, no), {});
    assert.equal(no.asked.length, 1);
    assert.equal((await a.load(dir, yes))["FROM_ENVRC"], "one");
    assert.equal(yes.asked.length, 1);
    // Blocked: each session is told once.
    writeFileSync(join(root, "block.flag"), "");
    const c = new DirenvEnvironment(undefined, secrets);
    const toldA = ports();
    const toldC = ports();
    await a.load(dir, toldA);
    await c.load(dir, toldC);
    assert.deepEqual([toldA.told, toldC.told], [[".envrc is blocked"], [".envrc is blocked"]]);
  });

  it("finds the .envrc above the command's directory", async () => {
    const dir = project("parent");
    mkdirSync(join(dir, "sub"));
    assert.equal(
      (await new DirenvEnvironment().load(join(dir, "sub"), ports()))["FROM_ENVRC"],
      "one",
    );
  });

  it("does nothing without an .envrc, and says so when direnv is missing", async () => {
    const direnv = new DirenvEnvironment();
    const plain = join(root, "plain");
    mkdirSync(plain);
    const p = ports();
    assert.deepEqual(await direnv.load(plain, p), {});
    assert.equal(p.asked.length, 0);
    const dir = project("nodirenv");
    process.env["PATH"] = "/nonexistent";
    const bare = new DirenvEnvironment(() => ({ PATH: "/nonexistent" }));
    assert.deepEqual(await bare.load(dir, p), {});
    assert.deepEqual(p.told, [".envrc not loaded"]);
  });

  it("masks every value the .envrc adds except directory lists and short values", async () => {
    writeFileSync(join(root, "extra.flag"), "");
    const dir = project("extra");
    const secrets = new DirenvSecrets();
    const env = await new DirenvEnvironment(
      () => ({ ...process.env, PATH: `${bin}:/usr/bin` }),
      secrets,
    ).load(dir, ports());
    assert.equal(env["PATH"], "/opt/tool/bin:/usr/bin");
    assert.deepEqual(secrets.values(), ["postgres://u:hunter2pw@db/app"]);
  });

  it("hands credential-named values to the redactor", async () => {
    const dir = project("secrets");
    const direnv = new DirenvEnvironment();
    let changed = 0;
    direnv.secrets.onChange(() => void changed++);
    await direnv.load(dir, ports());
    assert.deepEqual(direnv.secrets.values(), ["tok-abcdef123456"]);
    assert.ok("tok-abcdef123456".length >= HELD_SECRET_MIN_LENGTH);
    assert.ok(changed > 0);
  });

  it("keeps only the session's current value masked across rotating exports", async () => {
    const dir = project("rotating", "seed");
    const secrets = new DirenvSecrets();
    const redactor = new Redactor();
    redactor.watchStored(secrets);
    const direnv = new DirenvEnvironment(undefined, secrets);
    for (let n = 0; n < 50; n++) {
      writeFileSync(join(dir, ".envrc"), `rotating-value-${n}`);
      const env = await direnv.load(dir, ports());
      assert.deepEqual(secrets.values(), [`rotating-value-${n}`, "tok-abcdef123456"].toSorted());
      assert.equal(redactor.text("transcript", `out ${env["FROM_ENVRC"]}`), "out [redacted]");
    }
    // Control: a value of an earlier command is no longer held, so it is no longer masked.
    assert.equal(redactor.text("transcript", "out rotating-value-3"), "out rotating-value-3");
  });

  it("stops masking a session's values when it ends while another's stay", async () => {
    const dirA = project("sess-a", "alpha-session-secret");
    const dirB = project("sess-b", "bravo-session-secret");
    const secrets = new DirenvSecrets();
    const redactor = new Redactor();
    redactor.watchStored(secrets);
    const a = new DirenvEnvironment(undefined, secrets);
    const b = new DirenvEnvironment(undefined, secrets);
    await a.load(dirA, ports());
    await b.load(dirB, ports());
    const text = "alpha-session-secret bravo-session-secret";
    assert.equal(redactor.text("transcript", text), "[redacted] [redacted]");
    a.release();
    assert.equal(redactor.text("transcript", text), "alpha-session-secret [redacted]");
  });
});
