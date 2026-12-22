import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi, afterAll } from "vitest";
import { CredentialStore } from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

afterEach(() => vi.unstubAllEnvs());

/** An OS secret tool that records every run and refuses, so the store falls back to its file. */
function refusingTool() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-lazy-"));
  temporaryRoots.push(root);
  const bin = join(root, "bin");
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  for (const directory of [bin, state, workspace]) mkdirSync(directory, { mode: 0o700 });
  const log = join(root, "runs.log");
  for (const tool of ["security", "secret-tool"]) {
    writeFileSync(
      join(bin, tool),
      `#!/bin/sh\necho run >> "${log}"\ncat > /dev/null 2>&1 < /dev/null\nexit 1\n`,
    );
    chmodSync(join(bin, tool), 0o755);
  }
  vi.stubEnv("PATH", `${bin}:${process.env["PATH"] ?? ""}`);
  vi.stubEnv("SYPI_CREDENTIAL_STORE", "");
  const runs = (): number =>
    existsSync(log) ? readFileSync(log, "utf8").split("\n").length - 1 : 0;
  return { state, workspace, runs };
}

describe.skipIf(process.platform === "win32")("the OS secret store is probed on first use", () => {
  it("does not run the OS tools when a store opens with no secrets to read or move", () => {
    const box = refusingTool();
    const store = new CredentialStore(box.state, box.workspace);
    expect(store.identities()).toEqual([]);
    expect(box.runs()).toBe(0);
  });

  it("probes when a secret is first saved, once for every store of the process", () => {
    const box = refusingTool();
    const first = new CredentialStore(box.state, box.workspace);
    first.save(
      { provider: "responses", accountId: "a", model: "m", kind: "responses" },
      { type: "api-key", apiKey: "sk-test-secret" },
    );
    const probed = box.runs();
    expect(probed).toBeGreaterThan(0);
    const second = new CredentialStore(box.state, box.workspace);
    expect(second.protection.storage).toBe("file");
    expect(box.runs()).toBe(probed);
  });
});
