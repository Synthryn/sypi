import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import lockfile from "proper-lockfile";
import { onProfileChange, refreshProfileChanges, setActiveProfile } from "../src/core/profile.ts";
import { ProfileScopedState } from "../src/core/profile-state.ts";

let root: string;
let agentDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-profile-state-"));
  agentDir = join(root, "state");
  cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(agentDir, "profiles", "personal.json"), "{}\n");
  writeFileSync(join(agentDir, "profiles", "work.json"), "{}\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function pin(name: string): void {
  mkdirSync(join(cwd, ".sypi"), { recursive: true });
  writeFileSync(join(cwd, ".sypi", "profile"), `${name}\n`);
}

function store(projectTrusted: boolean): ProfileScopedState<string> {
  return new ProfileScopedState({
    cwd,
    agentDir,
    projectTrusted,
    domain: "effort",
    decode: (value) => (typeof value === "string" ? value : undefined),
  });
}

describe("ProfileScopedState", () => {
  it("reads and writes only through the caller's trusted effective profile", () => {
    pin("work");
    const global = store(false);
    const trusted = store(true);

    global.write("low");
    trusted.write("high");

    expect(global.read()).toBe("low");
    expect(trusted.read()).toBe("high");
    expect(statSync(global.path).mode & 0o777).toBe(0o600);
  });

  it("runs a migration once, validates candidates, and never clobbers saved values", () => {
    const state = store(false);
    state.write("low");
    const load = vi.fn<() => Record<string, unknown>>(() => ({
      personal: "max",
      work: "high",
      "../escape": "high",
      bad: 42,
    }));

    expect(state.migrateOnce("models-json", load)).toEqual({ ran: true, imported: 2 });
    expect(state.migrateOnce("models-json", load)).toEqual({ ran: false, imported: 0 });
    expect(load).toHaveBeenCalledOnce();
    expect(state.read()).toBe("low");

    pin("work");
    expect(store(true).read()).toBe("high");
    const persisted = JSON.parse(readFileSync(state.path, "utf-8")) as unknown;
    expect(persisted).toMatchObject({ migrations: { "models-json": true } });
  });

  it("refuses an unsupported on-disk state version before loading migration candidates", () => {
    const state = store(false);
    const unsupported = '{"version":2,"profiles":{},"migrations":{}}\n';
    writeFileSync(state.path, unsupported, "utf-8");
    const load = vi.fn<() => Record<string, unknown>>(() => ({ personal: "high" }));

    expect(() => state.migrateOnce("legacy-effort-json", load)).toThrow("expected version 1");
    expect(load).not.toHaveBeenCalled();
    expect(readFileSync(state.path, "utf-8")).toBe(unsupported);
  });

  it("retries bounded lock contention and rejects malformed persisted state", () => {
    const state = store(false);
    const original = lockfile.lockSync.bind(lockfile);
    const lock = vi
      .spyOn(lockfile, "lockSync")
      .mockImplementationOnce(() => {
        throw Object.assign(new Error("busy"), { code: "ELOCKED" });
      })
      .mockImplementationOnce(() =>
        original(state.path, { lockfilePath: `${state.path}.lock`, realpath: false }),
      );
    state.write("medium");
    expect(state.read()).toBe("medium");
    lock.mockRestore();

    writeFileSync(state.path, "{}\n");
    expect(() => state.write("high")).toThrow("expected version 1");
  });
});

describe("profile changes", () => {
  it("notifies only listeners whose trust-scoped effective profile changed", () => {
    pin("work");
    const globalListener = vi.fn<(profileName: string) => void>();
    const pinnedListener = vi.fn<(profileName: string) => void>();
    const stopGlobal = onProfileChange({ cwd, agentDir, projectTrusted: false }, globalListener);
    const stopPinned = onProfileChange({ cwd, agentDir, projectTrusted: true }, pinnedListener);

    setActiveProfile(agentDir, "work");
    setActiveProfile(agentDir, "personal");

    expect(globalListener.mock.calls).toEqual([["work"], ["personal"]]);
    expect(pinnedListener).not.toHaveBeenCalled();
    stopGlobal();
    stopPinned();
  });

  it("refreshes external changes and isolates listener failures", () => {
    const failed = vi.fn<(profileName: string) => void>(() => {
      throw new Error("listener failed");
    });
    const healthy = vi.fn<(profileName: string) => void>();
    const stopFailed = onProfileChange({ cwd, agentDir, projectTrusted: false }, failed);
    const stopHealthy = onProfileChange({ cwd, agentDir, projectTrusted: false }, healthy);
    writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: "work" }));

    expect(() => refreshProfileChanges(agentDir)).toThrow(AggregateError);
    expect(failed).toHaveBeenCalledWith("work");
    expect(healthy).toHaveBeenCalledWith("work");
    stopFailed();
    stopHealthy();
  });
});
