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

function store(
  projectTrusted: boolean,
  storage: "shared" | "profile" = "shared",
): ProfileScopedState<string> {
  return new ProfileScopedState({
    cwd,
    agentDir,
    projectTrusted,
    storage,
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

  it("can persist each profile in its own directory without creating paths on read", () => {
    pin("work");
    const work = store(true, "profile");
    setActiveProfile(agentDir, "personal");
    const personal = store(false, "profile");

    expect(work.path).toBe(join(agentDir, "profiles", "work", "state", "effort.json"));
    expect(personal.path).toBe(join(agentDir, "profiles", "personal", "state", "effort.json"));
    expect(work.read()).toBeUndefined();
    expect(personal.read()).toBeUndefined();
    expect(() => statSync(join(agentDir, "profiles", "work", "state"))).toThrow(/no such file/i);
    expect(() => statSync(join(agentDir, "profiles", "personal", "state"))).toThrow(
      /no such file/i,
    );

    work.write("high");
    expect(work.read()).toBe("high");
    expect(personal.read()).toBeUndefined();
    expect(readFileSync(work.path, "utf-8")).toContain('"work": "high"');
    expect(() => statSync(personal.path)).toThrow(/no such file/i);
  });

  it("keeps migration markers inside the selected profile state", () => {
    setActiveProfile(agentDir, "personal");
    const personal = store(false, "profile");
    pin("work");
    const work = store(true, "profile");
    const load = vi
      .fn<() => Record<string, unknown>>()
      .mockReturnValueOnce({ personal: "low" })
      .mockReturnValueOnce({ work: "high" });

    expect(personal.migrateOnce("seed", load)).toEqual({ ran: true, imported: 1 });
    expect(personal.migrateOnce("seed", load)).toEqual({ ran: false, imported: 0 });
    expect(work.migrateOnce("seed", load)).toEqual({ ran: true, imported: 1 });
    expect(work.read()).toBe("high");
    expect(personal.read()).toBe("low");
    expect(work.path).not.toBe(personal.path);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid storage modes and state path names", () => {
    expect(
      () =>
        new ProfileScopedState({
          cwd,
          agentDir,
          projectTrusted: false,
          domain: "effort",
          storage: "invalid" as "shared",
          decode: (value) => (typeof value === "string" ? value : undefined),
        }),
    ).toThrow("invalid profile state storage");

    expect(
      () =>
        new ProfileScopedState({
          cwd,
          agentDir,
          projectTrusted: false,
          domain: "../escape",
          storage: "profile",
          decode: (value) => (typeof value === "string" ? value : undefined),
        }),
    ).toThrow("invalid state domain");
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
