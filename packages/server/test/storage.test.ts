import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});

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
