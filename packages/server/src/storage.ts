import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type TSchema, Type } from "typebox";
import { Check } from "typebox/value";
import { getInstancesPath, getMachinePath, getServerDir } from "./config.ts";
import { INSTANCE_STATUSES, type InstanceRecord, type MachineRecord } from "./types.ts";

/** Machine and instance records describe this host; only its owner may read them. */
const STATE_FILE_MODE = 0o600;

const MACHINE_RECORD_SCHEMA = Type.Object({
  id: Type.String(),
  createdAt: Type.String(),
  lastSeenAt: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
});

const INSTANCE_RECORDS_SCHEMA = Type.Array(
  Type.Object({
    id: Type.String(),
    status: Type.Union(INSTANCE_STATUSES.map((status) => Type.Literal(status))),
    cwd: Type.String(),
    createdAt: Type.String(),
    lastSeenAt: Type.Optional(Type.String()),
    label: Type.Optional(Type.String()),
    sessionId: Type.Optional(Type.String()),
    sessionFile: Type.Optional(Type.String()),
    radiusPiId: Type.Optional(Type.String()),
  }),
);

/** Paths already reported, so a corrupt file every request logs only once. */
const reportedCorrupt = new Set<string>();

function reportCorrupt(path: string, reason: string): void {
  if (reportedCorrupt.has(path)) return;
  reportedCorrupt.add(path);
  process.stderr.write(`state file ${path} ${reason} — continuing without it\n`);
}

/**
 * A state file the server cannot interpret must not stop it from starting, or a
 * single bad write becomes a boot loop. The file is reported and treated as
 * absent, which re-registers the machine and rebuilds the instance list.
 */
function readState<T>(path: string, schema: TSchema, fallback: T): T {
  if (!existsSync(path)) {
    return fallback;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    reportCorrupt(
      path,
      `is not valid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
    return fallback;
  }

  if (!Check(schema, parsed)) {
    reportCorrupt(path, "has an unexpected shape");
    return fallback;
  }
  reportedCorrupt.delete(path);
  return parsed as T;
}

function ensureServerDir(): void {
  const serverDir = getServerDir();
  if (!existsSync(serverDir)) {
    mkdirSync(serverDir, { recursive: true, mode: 0o700 });
  }
}

function writeFileAtomic(path: string, data: string): void {
  // A fixed `.tmp` name is not atomic against a second writer: both would write
  // the same scratch file and the later rename would publish a mix. The unique
  // name is also what makes the cleanup below safe to unlink unconditionally.
  const tmpPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, data, { mode: STATE_FILE_MODE });
    // umask can clear bits the create mode asked for, and the rename carries the
    // temporary file's mode onto the destination, so it is set before the swap.
    chmodSync(tmpPath, STATE_FILE_MODE);
    renameSync(tmpPath, path);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

export function loadMachine(): MachineRecord | undefined {
  return readState<MachineRecord | undefined>(getMachinePath(), MACHINE_RECORD_SCHEMA, undefined);
}

export function saveMachine(machine: MachineRecord): void {
  ensureServerDir();
  writeFileAtomic(getMachinePath(), JSON.stringify(machine, null, 2));
}

export function loadInstances(): InstanceRecord[] {
  return readState<InstanceRecord[]>(getInstancesPath(), INSTANCE_RECORDS_SCHEMA, []);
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
