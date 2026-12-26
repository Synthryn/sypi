import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  rememberedGrant,
  setCommandSafety,
} from "../../../../packages/runtime/src/sessions/command-policy.ts";

const directories: string[] = [];
afterEach(() => {
  setCommandSafety({ splitAnd: false });
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

/** Which commands a consent that remembers every exact command is asked about, for one script. */
function matched(script: string): string[] {
  const bin = mkdtempSync(join(realpathSync(tmpdir()), "sypi-chain-"));
  directories.push(bin);
  // Real executables named like the shell words, so only the chain rules can refuse them.
  for (const name of ["cd", "build"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\n");
    chmodSync(join(bin, name), 0o755);
  }
  const asked: string[] = [];
  const consent = {
    match: (_profile: string, _authority: unknown, selector: { executable: string }) => {
      if (!selector.executable.startsWith(bin)) return undefined;
      asked.push(selector.executable);
      return { current: () => true };
    },
  };
  setCommandSafety({ splitAnd: true });
  const claim = rememberedGrant(
    consent as never,
    { grants: [] } as never,
    { profileId: "p" },
    bin,
    {
      executable: "/bin/sh",
      argv: ["-c", script],
      cwd: bin,
      environment: { PATH: bin },
    },
  );
  return claim === undefined ? [] : asked;
}

it("splits a plain && chain but never one that changes directory or environment for later pieces", () => {
  expect(matched("build one && build two").length).toBeGreaterThan(1);
  for (const script of [
    "cd /tmp && build one",
    "export A=1 && build one",
    "set -e && build one",
    "build one && unset A",
  ])
    expect(matched(script)).toEqual([]);
});

it("does not let a grant for one program cover a workspace file the shell would run instead", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-chain-"));
  directories.push(root);
  const [workspace, links, bin] = ["workspace", "links", "bin"].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  for (const directory of [workspace, links, bin]) mkdirSync(directory);
  for (const program of [join(workspace, "planted"), join(bin, "build")]) {
    writeFileSync(program, "#!/bin/sh\n");
    chmodSync(program, 0o755);
  }
  const granted = join(bin, "build");
  const consent = {
    match: (_profile: string, _authority: unknown, selector: { executable: string }) =>
      selector.executable === granted ? { current: () => true } : undefined,
  };
  setCommandSafety({ splitAnd: true });
  const claim = (path = [links, bin].join(":")) =>
    rememberedGrant(consent as never, { grants: [] } as never, { profileId: "p" }, workspace, {
      executable: "/bin/sh",
      argv: ["-c", "build one && build two"],
      cwd: workspace,
      environment: { PATH: path },
    });
  expect(claim()).toBeDefined();
  // The shell searches these in the workspace, before the granted program's folder.
  for (const entry of ["", ".", "tools"]) expect(claim(`${entry}:${bin}`)).toBeUndefined();
  symlinkSync(join(workspace, "planted"), join(links, "build"));
  expect(claim()).toBeUndefined();
});
