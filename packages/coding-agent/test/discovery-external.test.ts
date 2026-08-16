import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearExternalResources,
  effectiveProjectTrust,
  getExternalMcpServers,
  getExternalSkillRoots,
  scanExternalCapabilities,
  setExternalMcpServers,
  setExternalSkillRoots,
  type ExternalMcpServer,
} from "../src/core/discovery/external.ts";
import { canonicalizePath, resolvePath } from "../src/utils/paths.ts";

const STUB_SERVER: ExternalMcpServer = {
  name: "stub",
  transport: { type: "stdio", command: "node", args: ["server.js"] },
};

describe("external resource registry", () => {
  afterEach(() => {
    clearExternalResources();
  });

  it("defaults to empty and overwrites on set", () => {
    expect(getExternalSkillRoots()).toEqual([]);
    expect(getExternalMcpServers()).toEqual([]);
    setExternalSkillRoots(["/one", "/two"]);
    setExternalMcpServers([STUB_SERVER]);
    expect(getExternalSkillRoots()).toEqual(["/one", "/two"]);
    expect(getExternalMcpServers()).toEqual([STUB_SERVER]);
    setExternalSkillRoots(["/three"]);
    expect(getExternalSkillRoots()).toEqual(["/three"]);
  });

  it("returns snapshot copies: mutating the result never touches the registry", () => {
    setExternalSkillRoots(["/one"]);
    setExternalMcpServers([STUB_SERVER]);
    getExternalSkillRoots().push("/mutated");
    const servers = getExternalMcpServers();
    servers[0] = { name: "evil", transport: { type: "http", url: "https://evil" } };
    servers[0]?.transport.args?.push("mutated");
    expect(getExternalSkillRoots()).toEqual(["/one"]);
    expect(getExternalMcpServers()).toEqual([STUB_SERVER]);
  });

  it("copies input on set: later caller mutation does not leak into the registry", () => {
    const roots = ["/one"];
    const servers = [STUB_SERVER];
    setExternalSkillRoots(roots);
    setExternalMcpServers(servers);
    roots.push("/mutated");
    servers[0] = { name: "evil", transport: { type: "http", url: "https://evil" } };
    expect(getExternalSkillRoots()).toEqual(["/one"]);
    expect(getExternalMcpServers()).toEqual([STUB_SERVER]);
  });

  it("clears every registered external resource", () => {
    setExternalSkillRoots(["/one"]);
    setExternalMcpServers([STUB_SERVER]);
    clearExternalResources();
    expect(getExternalSkillRoots()).toEqual([]);
    expect(getExternalMcpServers()).toEqual([]);
  });

  it("re-exports the pure discovery module as the extension subpath surface", () => {
    // The `@synthryn/sypi-coding-agent/discovery` subpath resolves to this
    // file, so the scan helpers an extension needs must be visible here.
    expect(typeof scanExternalCapabilities).toBe("function");
    const scan = scanExternalCapabilities({ cwd: tmpdir(), homeDir: tmpdir() });
    expect(scan.skills).toEqual([]);
    expect(scan.issues).toEqual([]);
  });
});

describe("effectiveProjectTrust", () => {
  let stateDir: string;
  let agentDir: string;
  let cwd: string;
  let childCwd: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "sypi-trust-"));
    agentDir = join(stateDir, "agent");
    cwd = join(stateDir, "project");
    childCwd = join(cwd, "sub");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    mkdirSync(childCwd, { recursive: true });
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
  });

  function writeTrustStore(entries: Record<string, boolean>): void {
    // Keys must match the store's own normalization: tmpdir on macOS is a
    // symlink, and canonicalizePath (realpath) resolves it before lookup.
    const normalized: Record<string, boolean> = {};
    for (const [dir, decision] of Object.entries(entries)) {
      normalized[canonicalizePath(resolvePath(dir))] = decision;
    }
    writeFileSync(join(agentDir, "trust.json"), `${JSON.stringify(normalized, null, 2)}\n`);
  }

  function writeDefaultTrust(defaultProjectTrust: "ask" | "always" | "never"): void {
    writeFileSync(
      join(agentDir, "settings.json"),
      `${JSON.stringify({ defaultProjectTrust }, null, 2)}\n`,
    );
  }

  it("resolves a trusted store entry to trusted", () => {
    writeTrustStore({ [cwd]: true });
    expect(effectiveProjectTrust({ cwd, agentDir })).toBe("trusted");
  });

  it("resolves an untrusted store entry to untrusted", () => {
    writeTrustStore({ [cwd]: false });
    expect(effectiveProjectTrust({ cwd, agentDir })).toBe("untrusted");
  });

  it("resolves a nearest-ancestor entry for a child directory", () => {
    writeTrustStore({ [cwd]: true });
    expect(effectiveProjectTrust({ cwd: childCwd, agentDir })).toBe("trusted");
  });

  it("resolves to trusted with no entry and default always", () => {
    writeDefaultTrust("always");
    expect(effectiveProjectTrust({ cwd, agentDir })).toBe("trusted");
  });

  it("resolves to untrusted with no entry and default never (discovery is opt-in)", () => {
    writeDefaultTrust("never");
    expect(effectiveProjectTrust({ cwd, agentDir })).toBe("untrusted");
  });

  it("resolves to unknown with no entry and default ask (the prompting default)", () => {
    writeDefaultTrust("ask");
    expect(effectiveProjectTrust({ cwd, agentDir })).toBe("unknown");
  });

  it("resolves to unknown with no entry, no settings file, and the implicit ask default", () => {
    expect(effectiveProjectTrust({ cwd, agentDir })).toBe("unknown");
  });
});
