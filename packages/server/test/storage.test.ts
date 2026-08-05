import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getInstancesPath, getMachinePath } from "../src/config.ts";
import {
  deleteMachine,
  getInstance,
  loadInstances,
  loadMachine,
  removeInstance,
  saveInstances,
  saveMachine,
  upsertInstance,
} from "../src/storage.ts";
import type { InstanceRecord, MachineRecord } from "../src/types.ts";

const previousServerDir = process.env.SYPI_SERVER_DIR;
const tempDirs: string[] = [];

function useTempServerDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "sypi-server-storage-test-"));
  tempDirs.push(directory);
  process.env.SYPI_SERVER_DIR = directory;
  return directory;
}

afterEach(() => {
  if (previousServerDir === undefined) delete process.env.SYPI_SERVER_DIR;
  else process.env.SYPI_SERVER_DIR = previousServerDir;
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
  vi.restoreAllMocks();
});

function writeStateFile(path: string, contents: string): string[] {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, contents);
  const reported: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    reported.push(String(chunk));
    return true;
  });
  return reported;
}

describe("server storage", () => {
  it("round-trips and deletes machine state in an isolated directory", () => {
    const directory = useTempServerDir();
    const machine: MachineRecord = {
      id: "machine-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      label: "test machine",
    };

    expect(loadMachine()).toBeUndefined();
    saveMachine(machine);
    expect(loadMachine()).toEqual(machine);
    expect(directory).toContain("sypi-server-storage-test-");
    deleteMachine();
    expect(loadMachine()).toBeUndefined();
  });

  it("upserts, finds, lists, and removes instances", () => {
    useTempServerDir();
    const online: InstanceRecord = {
      id: "instance-1",
      status: "online",
      cwd: "/tmp/project",
      createdAt: "2026-01-01T00:00:00.000Z",
      label: "first",
    };
    const stopped: InstanceRecord = { ...online, status: "stopped", label: "stopped" };
    const second: InstanceRecord = { ...online, id: "instance-2", cwd: "/tmp/other" };

    expect(loadInstances()).toEqual([]);
    saveInstances([online]);
    upsertInstance(stopped);
    upsertInstance(second);
    expect(getInstance("instance-1")).toEqual(stopped);
    expect(loadInstances()).toEqual([stopped, second]);
    removeInstance("instance-1");
    expect(getInstance("instance-1")).toBeUndefined();
    expect(loadInstances()).toEqual([second]);
  });

  it.each([
    ["an object", "{}"],
    ["null", "null"],
    ["a record with the wrong field types", '[{"id":1,"status":"online"}]'],
    ["an unknown status", '[{"id":"i","status":"melted","cwd":"/","createdAt":"t"}]'],
    ["truncated JSON", '[{"id":"i",'],
  ])("recovers from an instances file holding %s", (_label, contents) => {
    useTempServerDir();
    const reported = writeStateFile(getInstancesPath(), contents);

    expect(loadInstances()).toEqual([]);
    expect(getInstance("instance-1")).toBeUndefined();
    expect(reported).toEqual([expect.stringContaining(getInstancesPath())]);
  });

  it.each([
    ["null", "null"],
    ["an array", "[]"],
    ["a record missing its id", '{"createdAt":"2026-01-01T00:00:00.000Z"}'],
    ["truncated JSON", '{"id":'],
  ])("recovers from a machine file holding %s", (_label, contents) => {
    useTempServerDir();
    const reported = writeStateFile(getMachinePath(), contents);

    expect(loadMachine()).toBeUndefined();
    expect(reported).toEqual([expect.stringContaining(getMachinePath())]);
  });

  it("keeps serving a corrupt instances file after it is rewritten", () => {
    useTempServerDir();
    writeStateFile(getInstancesPath(), "{}");
    const instance: InstanceRecord = {
      id: "instance-1",
      status: "online",
      cwd: "/tmp/project",
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    upsertInstance(instance);
    expect(loadInstances()).toEqual([instance]);
  });

  it.skipIf(process.platform === "win32")("writes machine and instance state owner-only", () => {
    useTempServerDir();
    saveMachine({ id: "machine-1", createdAt: "2026-01-01T00:00:00.000Z", label: "test machine" });
    saveInstances([
      {
        id: "instance-1",
        status: "online",
        cwd: "/tmp/project",
        createdAt: "2026-01-01T00:00:00.000Z",
        label: "first",
      },
    ]);

    expect(statSync(getMachinePath()).mode & 0o777).toBe(0o600);
    expect(statSync(getInstancesPath()).mode & 0o777).toBe(0o600);
  });
});
