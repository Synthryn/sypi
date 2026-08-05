import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { getInstancesPath, getMachinePath, getServerDir } from "./config.ts";
import type { InstanceRecord, MachineRecord } from "./types.ts";

/** Machine and instance records describe this host; only its owner may read them. */
const STATE_FILE_MODE = 0o600;

function ensureServerDir(): void {
  const serverDir = getServerDir();
  if (!existsSync(serverDir)) {
    mkdirSync(serverDir, { recursive: true, mode: 0o700 });
  }
}

function writeFileAtomic(path: string, data: string): void {
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, data, { mode: STATE_FILE_MODE });
  // umask can clear bits the create mode asked for, and the rename carries the
  // temporary file's mode onto the destination, so it is set before the swap.
  chmodSync(tmpPath, STATE_FILE_MODE);
  renameSync(tmpPath, path);
}

export function loadMachine(): MachineRecord | undefined {
  const machinePath = getMachinePath();
  if (!existsSync(machinePath)) {
    return undefined;
  }

  const data = readFileSync(machinePath, "utf-8");
  return JSON.parse(data) as MachineRecord;
}

export function saveMachine(machine: MachineRecord): void {
  ensureServerDir();
  writeFileAtomic(getMachinePath(), JSON.stringify(machine, null, 2));
}

export function deleteMachine(): void {
  const machinePath = getMachinePath();
  if (!existsSync(machinePath)) {
    return;
  }
  rmSync(machinePath);
}

export function loadInstances(): InstanceRecord[] {
  const instancesPath = getInstancesPath();
  if (!existsSync(instancesPath)) {
    return [];
  }

  const data = readFileSync(instancesPath, "utf-8");
  return JSON.parse(data) as InstanceRecord[];
}

export function saveInstances(instances: InstanceRecord[]): void {
  ensureServerDir();
  writeFileAtomic(getInstancesPath(), JSON.stringify(instances, null, 2));
}

export function getInstance(instanceId: string): InstanceRecord | undefined {
  return loadInstances().find((instance) => instance.id === instanceId);
}

export function upsertInstance(instance: InstanceRecord): void {
  const instances = loadInstances();
  const index = instances.findIndex((existing) => existing.id === instance.id);
  if (index === -1) {
    instances.push(instance);
    saveInstances(instances);
    return;
  }

  instances[index] = instance;
  saveInstances(instances);
}

export function removeInstance(instanceId: string): void {
  const instances = loadInstances().filter((instance) => instance.id !== instanceId);
  saveInstances(instances);
}
